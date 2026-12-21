import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDataBatch } from '../../tools/ue427/src/data/data-batch.mjs';
import { assertDataBatchReceipt } from '../../tools/ue427/src/data/data-batch-receipt.mjs';
import { assertDataStructureReceipt } from '../../tools/ue427/src/data/data-structure-receipt.mjs';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { BUILD_ID, liveCapabilitiesFor } from '../../tools/ue427/src/contract/wire.mjs';
import { resolve } from 'node:path';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import { createServer } from 'node:http';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { dataReferenceValue } from '../../tools/ue427/src/data/data-reference.mjs';
import { dataRowValue, sameDataRowValue } from '../../tools/ue427/src/data/data-row.mjs';

// --- data-batch.test.mjs ---
{
const operation = () => ({ opId: 'one', op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' }, expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } });
const batch = () => ({ expectedDirty: false, operations: [operation()] });
test('data batch accepts exact selectors and rejects ambiguous or unsafe input', () => {
  assert.equal(parseDataBatch(batch()).operations[0].value.value, 11);
  for (const change of [
    b => { b.operations[0].value.value = 2147483648; },
    b => { b.operations[0].value.value = -0; },
    b => { b.operations[0].target.row = 'Row'; },
    b => { b.operations[0].target.extra = 'ignored'; },
    b => { b.operations.push(operation()); },
    b => { b.operations[0].value = { type: 'float', value: Infinity }; },
  ]) { const input = batch(); change(input); assert.throws(() => parseDataBatch(input)); }
});

test('data batch receipt validates observed values and effects', () => {
  const op = operation(); const request = { asset: '/Game/Data', batch: { operations: [op] } };
  const item = { op_id: op.opId, status: 'ok', mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true, value_before: op.expected, value_after: op.value };
  const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, load_may_modify_other_assets: false, dependency_load_attempted: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [item], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 'one', status: 'observed', baseline: item.value_after, actual: item.value_after }] } };
  assert.doesNotThrow(() => assertDataBatchReceipt(receipt, request));
  const lost = { ...receipt, status: 'failed', undo: 'no_group_guaranteed', end_boundary: { mode: 'end_boundary', status: 'transaction_changed', observations: [] }, operation_results: [{ ...item, status: 'failed', error: 'data_postcondition_mismatch' }] };
  assert.doesNotThrow(() => assertDataBatchReceipt(lost, request));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, undo: 'no_group_guaranteed' }, request));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, possibly_modified: false }, request));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, operation_results: [{ ...item, value_after: { type: 'int', value: 12 } }] }, request));
});

test('data batch authorization and capability precede publication', async () => {
  const args = { project: resolve('Fixture.uproject'), session: 'session', asset: '/Game/Data', batch: batch() };
  let calls = 0, seen;
  const denied = createUE427Service({ policy: { assertWritable: () => true, authorize: context => { seen = context; return false; } }, editorRequest: () => { calls++; } });
  await assert.rejects(denied.execute('ue427_data_batch', args)); assert.equal(calls, 0); assert.equal(seen.operation, 'data_batch'); assert.equal(seen.effects.save, false); assert.equal(seen.effects.loadTarget, true); assert.equal(seen.effects.loadDependenciesAndPostLoad, true); assert.match(seen.reason, /target and dependencies may load and run PostLoad/i);
  const missing = createUE427Service({ policy: { assertWritable: () => true, authorize: () => true }, editorRequest: async request => { calls++; assert.equal(request.operation, 'status'); return { report: { status: 'ready', build_id: BUILD_ID, session: 'session', capabilities: liveCapabilitiesFor('status', 'full') } }; } });
  await assert.rejects(missing.execute('ue427_data_batch', args), /capability mismatch/); assert.equal(calls, 1);
});

test('data structure receipt exposes exact identities and bounded observations', () => {
  const request = { asset: '/Game/Data' };
  const receipt = { asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_attempted: false, possibly_modified: false, load_may_modify_other_assets: false, possibly_modified_asset: '', asset_kind: 'data_asset', asset_class: '/Script/Test.Asset', dirty: false, selected_row: '', fields_truncated: false, rows_truncated: false, budget_exhausted: false, values_partial: false, complete_for_scope: true, fields: [{ name: 'Number', type: 'IntProperty', declaration_owner: '/Script/Test.Asset', array_dim: 1 }], values: [{ name: 'Number', value: 7, scalar: { type: 'int', value: 7 } }] };
  assert.doesNotThrow(() => assertDataStructureReceipt(receipt, request));
  assert.throws(() => assertDataStructureReceipt({ ...receipt, values: [{ ...receipt.values[0], name: 'Other' }] }, request));
  assert.throws(() => assertDataStructureReceipt({ ...receipt, budget_exhausted: true }, request));
});

test('resident data structure read requires load-class authorization', async () => {
  const args = { project: resolve('Fixture.uproject'), session: 'session', asset: '/Game/Data' }; let context, calls = 0;
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: value => { context = value; return false; } }, editorRequest: () => { calls++; } });
  await assert.rejects(service.execute('ue427_data_inspect', args)); assert.equal(context.operation, 'read_data_structure'); assert.notEqual(context.viewOnly, true); assert.match(context.reason, /target and dependencies may load and run PostLoad/i); assert.equal(calls, 0);
});

for (const submitRejected of [false, true]) test('data batch distinguishes rejected submit and unknown lookup ' + submitRejected, async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-data-recovery-')); t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(root, 'Fixture.uproject'), mailbox = await installTransport(t, project); let submitted, submissions = 0;
  const server = createServer(async (req, res) => { const chunks = []; for await (const chunk of req) chunks.push(chunk); const input = JSON.parse(Buffer.concat(chunks)); const body = req.url === '/request' ? input.request : input; if (req.url === '/request') { submitted = body; submissions++; } res.end(JSON.stringify({ schema: 'ue427.execution.v2', project: body.project, session: body.session, request_id: body.request_id, state: req.url === '/request' && !submitRejected ? 'accepted' : 'rejected', error: 'unauthorized' })); });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => new Promise(done => server.close(done)));
  const path = resolve(mailbox, 'endpoint.json'), endpoint = JSON.parse(await readFile(path, 'utf8')); endpoint.http_url = 'http://127.0.0.1:' + server.address().port; endpoint.ws_url = 'ws://127.0.0.1:' + server.address().port; await writeFile(path, JSON.stringify(endpoint));
  const request = publicRequest('ue427_data_batch', { project, session: 'session-A', asset: '/Game/Data', batch: batch() });
  await assert.rejects(editorRequest(request), error => { assert.equal(error.recovery.outcome, submitRejected ? 'rejected' : 'unknown'); assert.equal(error.recovery.mayHaveModifiedAsset, !submitRejected); assert.equal(error.recovery.replayAllowed, false); assert.equal(error.requestId, submitted.request_id); return true; });
  assert.equal(submissions, 1); assert.equal(submitted.operation, 'data_batch');
});

test('data batch requires exactly representable binary32 input', () => {
  const input = batch(); input.operations[0].expected = { type: 'float', value: 1.25 }; input.operations[0].value = { type: 'float', value: 2.5 }; assert.doesNotThrow(() => parseDataBatch(input));
  input.operations[0].value = { type: 'float', value: 1.1 }; assert.throws(() => parseDataBatch(input));
});

test('floating signed zero round trips as canonical JSON zero', () => {
  const input = batch(); input.operations[0].expected = { type: 'float', value: -0 }; input.operations[0].value = { type: 'float', value: -0 }; const parsed = parseDataBatch(input); assert.equal(JSON.parse(JSON.stringify(parsed)).operations[0].expected.value, 0);
  const duplicate = batch(); duplicate.operations[0] = { ...duplicate.operations[0], op: 'set_container', expected: { type: 'scalar_set', elementType: 'float', values: [] }, value: { type: 'scalar_set', elementType: 'float', values: [{ type: 'float', value: 0 }, { type: 'float', value: -0 }] } }; assert.throws(() => parseDataBatch(duplicate));
});

test('structure input binds every field identity independently of order', () => {
  const path = '/Script/CoreUObject.Vector', field = value => ({ owner: path, value: { type: 'float', value } });
  const before = { type: 'struct', structPath: path, fields: { X: field(1), Y: field(2), Z: field(3) } }, after = { type: 'struct', structPath: path, fields: { Z: field(3), Y: field(2), X: field(9) } };
  const input = batch(); input.operations[0] = { ...input.operations[0], op: 'set_struct', expected: before, value: after }; assert.doesNotThrow(() => parseDataBatch(input));
  const missing = structuredClone(input); delete missing.operations[0].value.fields.Z; assert.throws(() => parseDataBatch(missing));
  const renamed = structuredClone(input); renamed.operations[0].value.fields.X.owner = '/Script/Fake.Vector'; assert.throws(() => parseDataBatch(renamed));
  const alias = structuredClone(input); alias.operations[0].value.fields.x = field(9); assert.throws(() => parseDataBatch(alias));
  const imprecise = structuredClone(input); imprecise.operations[0].value.fields.X.value.value = 1.1; assert.throws(() => parseDataBatch(imprecise));
  const accessor = structuredClone(input); Object.defineProperty(accessor.operations[0].value.fields.X, 'extra', { enumerable: true, get() { throw Error('must not run'); } }); assert.throws(() => parseDataBatch(accessor), TypeError);
});

test('scalar containers reject ambiguous keys and compare unordered values', () => {
  const n = value => ({ type: 'int', value }); const map = values => ({ type: 'scalar_map', keyType: 'int', valueType: 'int', values: values.map(([key, value]) => ({ key: n(key), value: n(value) })) });
  const input = batch(); input.operations[0] = { ...input.operations[0], op: 'set_container', expected: map([[1, 2], [3, 4]]), value: map([[9, 10]]) };
  assert.doesNotThrow(() => parseDataBatch(input));
  const duplicate = structuredClone(input); duplicate.operations[0].value.values.push({ key: n(9), value: n(11) }); assert.throws(() => parseDataBatch(duplicate));
  const oversized = structuredClone(input); oversized.operations[0].value = { type: 'scalar_array', elementType: 'int', values: Array(65).fill(n(0)) }; assert.throws(() => parseDataBatch(oversized));
  const item = { op_id: 'one', status: 'ok', mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true, value_before: map([[3, 4], [1, 2]]), value_after: input.operations[0].value };
  const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, load_may_modify_other_assets: false, dependency_load_attempted: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [item], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 'one', status: 'observed', baseline: item.value_after, actual: item.value_after }] } };
  assert.doesNotThrow(() => assertDataBatchReceipt(receipt, { asset: '/Game/Data', batch: input }));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, operation_results: [{ ...item, value_after: map([[9, 11]]) }] }, { asset: '/Game/Data', batch: input }));
});

test('incomplete reads never expose complete container snapshots', () => {
  const receipt = { asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_attempted: false, possibly_modified: false, load_may_modify_other_assets: false, possibly_modified_asset: '', asset_kind: 'data_asset', asset_class: '/Script/Test.Asset', dirty: false, selected_row: '', fields_truncated: false, rows_truncated: false, budget_exhausted: false, values_partial: false, complete_for_scope: true, fields: [{ name: 'Items', type: 'ArrayProperty', declaration_owner: '/Script/Test.Asset', array_dim: 1 }], values: [{ name: 'Items', value: [1, 2], container_value_status: 'complete', container_value: { type: 'scalar_array', elementType: 'int', values: [{ type: 'int', value: 1 }, { type: 'int', value: 2 }] } }] };
  assert.doesNotThrow(() => assertDataStructureReceipt(receipt, { asset: '/Game/Data' }));
  assert.throws(() => assertDataStructureReceipt({ ...receipt, fields_truncated: true, complete_for_scope: false }, { asset: '/Game/Data' }));
  assert.throws(() => assertDataStructureReceipt({ ...receipt, values: [{ ...receipt.values[0], container_value_status: 'incomplete' }] }, { asset: '/Game/Data' }));
});
}

// --- data-end-boundary.test.mjs ---
{
test('end boundary binds projections and verifies both snapshots', () => {
  const op = (id, field) => ({ opId: id, op: 'set_scalar', target: { field, owner: '/Script/Test.Data' }, expected: { type: 'int', value: 7 }, value: { type: 'int', value: 11 } });
  const first = op('one', 'Number'), second = op('two', 'Other');
  const result = x => ({ op_id: x.opId, status: 'ok', mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true, value_before: x.expected, value_after: x.value });
  const observed = x => ({ op_id: x.opId, status: 'observed', baseline: structuredClone(x.value), actual: structuredClone(x.value) });
  const request = { asset: '/Game/Data', batch: { operations: [first, second] } };
  const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, load_may_modify_other_assets: false, dependency_load_attempted: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [result(first), result(second)], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [observed(first), observed(second)] } };
  assert.doesNotThrow(() => assertDataBatchReceipt(receipt, request));
  const changed = structuredClone(receipt); changed.end_boundary.observations[0].actual.value = 99; changed.status = 'error'; changed.end_boundary.status = 'changed'; assert.doesNotThrow(() => assertDataBatchReceipt(changed, request));
  for (const state of ['stable', 'unobservable']) { const forged = structuredClone(changed); forged.end_boundary.status = state; assert.throws(() => assertDataBatchReceipt(forged, request)); }
  const mixed = structuredClone(changed); mixed.end_boundary.status = 'unobservable'; mixed.end_boundary.observations[1].status = 'unobservable'; delete mixed.end_boundary.observations[1].actual; assert.doesNotThrow(() => assertDataBatchReceipt(mixed, request));
  for (const bad of [null, false, 0, '']) { const invalid = structuredClone(mixed); invalid.end_boundary.observations[1].actual = bad; assert.throws(() => assertDataBatchReceipt(invalid, request)); }
  for (const alter of [b => b.observations.pop(), b => { b.observations[0].op_id = 'two'; }, b => { b.status = 'changed'; }, b => { b.observations[1].status = 'observed'; }]) { const invalid = structuredClone(mixed); alter(invalid.end_boundary); assert.throws(() => assertDataBatchReceipt(invalid, request)); }
  const lost = { ...receipt, status: 'error', undo: 'no_group_guaranteed', end_boundary: { mode: 'end_boundary', status: 'transaction_changed', observations: [] } }; assert.doesNotThrow(() => assertDataBatchReceipt(lost, request));
  assert.throws(() => assertDataBatchReceipt({ ...lost, undo: 'single_group_not_rollback' }, request));
});

test('end scalar snapshots obey the Data numeric domain', () => {
  for (const [type, invalid, legal, before, after] of [['float', 1.1, Math.fround(1.1), 7, 12], ['float', Infinity, 2 ** -149, 7, 12], ['int', -0, -2147483648, 7, 12], ['int', 2147483648, 2147483647, 7, 12], ['string', 'a\u007fb', 'x'.repeat(1024), 'old', 'short'], ['name', 'a\u0001b', 'BoundaryName', 'None', 'BoundaryName']]) {
    const op = { opId: 'one', op: 'set_scalar', target: { field: 'Number', owner: '/Script/Test.Data' }, expected: { type, value: before }, value: { type, value: after } };
    const request = { asset: '/Game/Data', batch: { operations: [op] } };
    const item = { op_id: 'one', status: 'ok', mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true, value_before: op.expected, value_after: op.value };
    const entry = { op_id: 'one', status: 'observed', baseline: { type, value: legal }, actual: { type, value: legal } };
    const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, load_may_modify_other_assets: false, dependency_load_attempted: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [item], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [entry] } };
    assert.doesNotThrow(() => assertDataBatchReceipt(receipt, request));
    for (const side of ['baseline', 'actual']) { const bad = structuredClone(receipt); bad.end_boundary.observations[0][side].value = invalid; assert.throws(() => assertDataBatchReceipt(bad, request)); }
    const both = structuredClone(receipt); both.end_boundary.observations[0].baseline.value = invalid; both.end_boundary.observations[0].actual.value = invalid; assert.throws(() => assertDataBatchReceipt(both, request));
  }
});
}

// --- data-reference.test.mjs ---
{
const ref = (type, objectPath) => ({ type, classPath: '/Script/Engine.DataAsset', objectPath });
test('reference inputs preserve null, asset paths, and class identity', () => {
  assert.equal(dataReferenceValue(ref('soft_ref', '')), true);
  assert.equal(dataReferenceValue(ref('soft_ref', '/Game/Data/Missing.Missing')), true);
  assert.equal(dataReferenceValue(ref('soft_ref', '/Game/Data/Asset.Asset:Child')), false);
  const op = { opId: 'reference', op: 'set_reference', target: { field: 'Soft', owner: '/Script/Test.Asset' }, expected: ref('soft_ref', ''), value: ref('soft_ref', '/Game/Data/Missing.Missing') };
  assert.doesNotThrow(() => parseDataBatch({ expectedDirty: false, operations: [op] }));
  assert.throws(() => parseDataBatch({ expectedDirty: false, operations: [{ ...op, value: { ...op.value, classPath: '/Script/Fake.Asset' } }] }));
});
test('reference receipts distinguish unverified targets and reject impossible claims', () => {
  const op = { opId: 'reference', op: 'set_reference', target: { field: 'Soft', owner: '/Script/Test.Asset' }, expected: ref('soft_ref', ''), value: ref('soft_ref', '/Game/Data/Missing.Missing') };
  const item = { op_id: op.opId, status: 'ok', mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true, value_before: op.expected, value_after: op.value, reference_verification_before: 'null', reference_verification_after: 'unverified' };
  const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, load_may_modify_other_assets: false, dependency_load_attempted: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [item], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: op.opId, status: 'observed', baseline: op.value, actual: op.value }] } };
  const request = { asset: '/Game/Data', batch: { operations: [op] } };
  assert.doesNotThrow(() => assertDataBatchReceipt(receipt, request));
  const loaded = { ...receipt, target_was_resident: false, target_load_attempted: true, target_loaded_by_request: true, load_may_modify_other_assets: true }; assert.doesNotThrow(() => assertDataBatchReceipt(loaded, request)); assert.throws(() => assertDataBatchReceipt({ ...loaded, possibly_modified: false }, request));
  const skipped = { op_id: op.opId, status: 'not_executed', mutation_attempted: false, modify_attempted: false, write_attempted: false, pre_notification: false, post_notification: false }; assert.doesNotThrow(() => assertDataBatchReceipt({ ...loaded, status: 'error', operation_results: [skipped], undo: 'no_group_guaranteed', end_boundary: { mode: 'end_boundary', status: 'not_checked', observations: [] } }, request));
  const hardOp = { ...op, expected: ref('hard_ref', ''), value: ref('hard_ref', '/Game/Data/Related.Related') }; const hardItem = { ...item, value_before: hardOp.expected, value_after: hardOp.value, reference_verification_after: 'verified', dependency_path: hardOp.value.objectPath, dependency_load_attempted: true, dependency_target_returned: true }; const hardReceipt = { ...receipt, dependency_load_attempted: true, load_may_modify_other_assets: true, operation_results: [hardItem], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: hardOp.opId, status: 'observed', baseline: hardOp.value, actual: hardOp.value }] } }; const hardRequest = { ...request, batch: { operations: [hardOp] } }; assert.doesNotThrow(() => assertDataBatchReceipt(hardReceipt, hardRequest)); assert.throws(() => assertDataBatchReceipt({ ...hardReceipt, dependency_load_attempted: false, load_may_modify_other_assets: false }, hardRequest));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, operation_results: [{ ...item, reference_verification_after: 'incompatible' }] }, request));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, operation_results: [{ ...item, reference_verification_before: 'verified' }] }, request));
});
test('reference read snapshots carry verified or explicitly unknown status', () => {
  const receipt = { asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_attempted: false, possibly_modified: false, load_may_modify_other_assets: false, possibly_modified_asset: '', asset_kind: 'data_asset', asset_class: '/Script/Test.Asset', dirty: false, selected_row: '', fields_truncated: false, rows_truncated: false, budget_exhausted: false, values_partial: false, complete_for_scope: true, fields: [{ name: 'Soft', type: 'SoftObjectProperty', declaration_owner: '/Script/Test.Asset', array_dim: 1 }], values: [{ name: 'Soft', value: '/Game/Data/Missing.Missing', reference_value_status: 'complete', reference_value: ref('soft_ref', '/Game/Data/Missing.Missing'), reference_verification: 'unverified' }] };
  assert.doesNotThrow(() => assertDataStructureReceipt(receipt, { asset: '/Game/Data' }));
  const loaded = { ...receipt, target_was_resident: false, target_load_attempted: true, target_loaded_by_request: true, possibly_modified: true, load_may_modify_other_assets: true, possibly_modified_asset: '/Game/Data' }; assert.doesNotThrow(() => assertDataStructureReceipt(loaded, { asset: '/Game/Data' })); assert.throws(() => assertDataStructureReceipt({ ...loaded, possibly_modified: false }, { asset: '/Game/Data' }));
  assert.throws(() => assertDataStructureReceipt({ ...receipt, complete_for_scope: false, fields_truncated: true }, { asset: '/Game/Data' }));
  const { reference_verification, ...missing } = receipt.values[0]; assert.throws(() => assertDataStructureReceipt({ ...receipt, values: [missing] }, { asset: '/Game/Data' }));
});
}

// --- data-row.test.mjs ---
{
const row = { type: 'row', structPath: '/Script/Test.Row', fields: { Number: { owner: '/Script/Test.Row', value: { type: 'int', value: 7 } }, Keys: { owner: '/Script/Test.Row', value: { type: 'scalar_set', elementType: 'int', values: [{ type: 'int', value: 3 }, { type: 'int', value: 8 }] } } } };
const selector = row => ({ row, rowStruct: '/Script/Test.Row' });
const add = { opId: 'copy', op: 'add_row', target: selector('Copy'), sourceRow: 'Source', expected: row };
const remove = { opId: 'remove', op: 'delete_row', target: selector('Source'), expected: row };
test('complete row snapshots preserve identity and engine unordered values', () => {
  assert.equal(dataRowValue(row), true); const reversed = structuredClone(row); reversed.fields.Keys.value.values.reverse(); assert.equal(sameDataRowValue(row, reversed), true);
  const withTitle = value => ({ ...row, fields: { ...row.fields, Title: { owner: row.structPath, value: { type: 'string', value } } } });
  assert.equal(sameDataRowValue(withTitle('hello'), withTitle('Hello')), false);
  assert.doesNotThrow(() => parseDataBatch({ expectedDirty: false, operations: [add, remove] }));
  assert.throws(() => parseDataBatch({ expectedDirty: false, operations: [{ ...add, sourceRow: 'copy' }] }));
  assert.throws(() => parseDataBatch({ expectedDirty: false, operations: [{ ...remove, expected: { ...row, structPath: '/Script/Other.Row' } }] }));
  assert.equal(dataRowValue({ ...row, unexpected: true }), false);
});
test('row receipts report actual row existence and values', () => {
  const effect = { mutation_attempted: true, modify_attempted: true, write_attempted: true, pre_notification: true, post_notification: true }; const absent = { type: 'row_absent' };
  const receipt = { status: 'ok', asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_attempted: false, load_may_modify_other_assets: false, row_aba_detection: false, saved: false, possibly_modified: true, callbacks_may_modify_other_state: true, possibly_modified_asset: '/Game/Data', undo: 'single_group_not_rollback', operation_results: [{ op_id: 'copy', status: 'ok', ...effect, value_before: absent, value_after: row }, { op_id: 'remove', status: 'ok', ...effect, value_before: row, value_after: absent }], end_boundary: { mode: 'end_boundary', status: 'stable', observations: [{ op_id: 'copy', status: 'observed', baseline: row, actual: row }, { op_id: 'remove', status: 'observed', baseline: absent, actual: absent }] } };
  const request = { asset: '/Game/Data', batch: { operations: [add, remove] } }; assert.doesNotThrow(() => assertDataBatchReceipt(receipt, request));
  assert.throws(() => assertDataBatchReceipt({ ...receipt, operation_results: [{ ...receipt.operation_results[0], value_before: row }, receipt.operation_results[1]] }, request));
});
test('incomplete table reads never expose writable whole rows', () => {
  const receipt = { asset: '/Game/Data.Data', target_was_resident: true, target_load_attempted: false, target_loaded_by_request: false, dependency_load_attempted: false, possibly_modified: false, load_may_modify_other_assets: false, possibly_modified_asset: '', asset_kind: 'data_table', asset_class: '/Script/Engine.DataTable', dirty: false, selected_row: 'Source', row_struct: '/Script/Test.Row', row_names: ['Source'], row_count: 1, fields_truncated: false, rows_truncated: false, budget_exhausted: false, values_partial: false, complete_for_scope: true, schema_identity: { is_user_defined_struct: false, identity_valid: false }, fields: [{ name: 'Number', type: 'IntProperty', declaration_owner: '/Script/Test.Row', array_dim: 1 }, { name: 'Keys', type: 'SetProperty', declaration_owner: '/Script/Test.Row', array_dim: 1 }], values: [{ name: 'Number', value: 7, scalar: { type: 'int', value: 7 } }, { name: 'Keys', value: [3, 8], container_value_status: 'complete', container_value: { type: 'scalar_set', elementType: 'int', values: [{ type: 'int', value: 3 }, { type: 'int', value: 8 }] } }], row_value_status: 'complete', row_value: row };
  const request = { asset: '/Game/Data', row: 'Source' }; assert.doesNotThrow(() => assertDataStructureReceipt(receipt, request)); assert.throws(() => assertDataStructureReceipt({ ...receipt, fields_truncated: true, complete_for_scope: false }, request));
});
}
