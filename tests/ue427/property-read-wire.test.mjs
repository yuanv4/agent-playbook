import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, isAbsolute } from 'node:path';
import { createRequest, withSession, publicRequest } from '../../tools/ue427/src/request.mjs';
import { parseReceipt, parseOfflineReceipt } from '../../tools/ue427/src/protocol.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { BUILD_ID, PREVIOUS_READ_BUILD_ID, contractFor } from '../../tools/ue427/src/contract/wire.mjs';
import { propertyReadBudget } from '../../tools/ue427/src/property-read-contract.mjs';

const request = (extra = {}) => createRequest({ operation: 'read', project: 'C:/Fixture/Fixture.uproject', asset: '/Game/Textures/T_Read', propertyNames: ['SRGB', 'LODBias'], ...extra });
const field = (name, type, value, extra = {}) => ({ name, type, declaration_owner: '/Script/Engine.Texture', array_dim: 1, state: 'present', value, partial: false, unordered: false, ...extra });
function receipt(r, extra = {}) {
  return {
    schema: 'ue427-editor-receipt-v1', request_id: 'property-fixture', project: r.project, session: r.session ?? 'property-session', source: 'editor_memory',
    asset: `${r.asset}.${r.asset.slice(r.asset.lastIndexOf('/') + 1)}`, asset_class: '/Script/Engine.Texture2D', status: 'ok',
    view: 'properties', build_id: BUILD_ID, report_version: 'ue427-property-report-v1', capabilities: ['property_read_v1'],
    scope: contractFor('read', 'properties').scope, limitations: ['Resident stored fields only; references remain paths.'], complete_for_scope: true,
    load_if_needed: false, was_loaded: true, loaded_by_request: false,
    read: { target: { kind: r.target.kind, object_path: `${r.asset}.${r.asset.slice(r.asset.lastIndexOf('/') + 1)}`, class_path: '/Script/Engine.Texture2D' }, requested_target: r.target, discover: r.discover, requested_fields: r.propertyNames ?? [], budget: r.readBudget, schema_complete: true, budget_exhausted: false, fields: [field('SRGB', 'BoolProperty', false), field('LODBias', 'IntProperty', '0')] },
    ...extra,
  };
}
const parse = (value, r) => parseReceipt(JSON.stringify(value), { request: r, requestId: value.request_id });

test('property request snapshots target selection and finite budgets without accepting old public readers', () => {
  const input = { kind: 'object', expected_class: '/Script/Engine.Texture2D' };
  const r = request({ target: input });
  input.expected_class = '/Script/Engine.StaticMesh';
  assert.equal(r.target.expected_class, '/Script/Engine.Texture2D');
  assert.deepEqual(r.readBudget, { max_depth: 8, max_elements: 2048, max_bytes: 262144 });
  assert.equal(withSession(r, 'fresh').session, 'fresh');
  for (const extra of [{ loadIfNeeded: true }, { view: 'full' }, { rowNames: ['A'] }, { target: { kind: 'row' } }, { target: { kind: 'object', object_path: '/Game/Other.Other' } }, { propertyNames: ['SRGB', 'srgb'] }, { propertyNames: [] }, { readBudget: { max_depth: 0 } }]) assert.throws(() => request(extra));
  assert.throws(() => request({ target: { kind: 'object', expected_class: '/Script/Engine.StaticMesh' } }), /disabled_pending_synchronization/);
  for (const name of ['ue427_editor_inspect', 'ue427_niagara_inspect', 'ue427_widget_query', 'ue427_receipt_query']) assert.throws(() => publicRequest(name, { project: r.project, asset: r.asset }), /Unsupported tool/);
  for (const budget of [{ max_elements: 65537 }, { max_bytes: 1048577 }, { unknown: 1 }]) assert.throws(() => propertyReadBudget(budget));
});

test('property receipt retains typed false zero exact integers and unordered or omitted values', () => {
  const r = request();
  const value = parse(receipt(r), r);
  assert.equal(value.read.fields[0].value, false);
  assert.equal(value.read.fields[1].value, '0');
  const r64 = request({ propertyNames: ['Large', 'Bits', 'Members', 'Text'] });
  const data = receipt(r64);
  data.complete_for_scope = false;
  data.read.fields = [field('Large', 'Int64Property', '9007199254740993'), field('Bits', 'BoolProperty', [false, true], { array_dim: 2 }), field('Members', 'SetProperty', ['A', 'B'], { unordered: true }), field('Text', 'TextProperty', { omitted: 'text_unavailable' }, { state: 'omitted', reason: 'text_unavailable', partial: true })];
  assert.equal(parse(data, r64).read.fields[0].value, '9007199254740993');
  assert.equal(parse(data, r64).read.fields[2].unordered, true);
  assert.equal(parse(data, r64).read.fields[3].reason, 'text_unavailable');
});

test('property receipt rejects mismatched identity selection budget and scalar representation', () => {
  const r = request({ target: { kind: 'object', expected_class: '/Script/Engine.Texture2D' } });
  for (const mutate of [
    x => { x.read.target.class_path = '/Script/Engine.Material'; },
    x => { x.read.target.object_path = '/Game/Other.Other'; },
    x => { x.read.requested_target = { kind: 'object' }; },
    x => { x.read.requested_fields = ['LODBias', 'SRGB']; },
    x => { x.read.budget.max_depth = 9; },
    x => { x.read.fields[0].value = 0; },
    x => { x.read.fields[1].value = 0; },
    x => { x.read.fields.push(x.read.fields[0]); },
    x => { x.read.budget_exhausted = true; },
    x => { x.read.fields[0] = { name: 'SRGB', state: 'unexamined' }; },
    x => { x.source = 'disk'; },
  ]) {
    const data = JSON.parse(JSON.stringify(receipt(r)));
    mutate(data);
    assert.throws(() => parse(data, r));
  }
});

test('discovery and budgeted unknowns are distinct from missing values and old property builds', () => {
  const r = request({ discover: true, propertyNames: undefined });
  const data = receipt(r);
  data.read.fields = [{ ...field('Filter', 'ByteProperty', '0'), state: 'available' }];
  delete data.read.fields[0].value;
  assert.equal(parse(data, r).read.fields[0].state, 'available');
  const missing = request({ propertyNames: ['Missing', 'Later'] });
  const partial = receipt(missing);
  partial.complete_for_scope = false;
  partial.read.schema_complete = false;
  partial.read.budget_exhausted = true;
  partial.read.fields = [{ name: 'Missing', state: 'missing' }, { name: 'Later', state: 'unexamined' }];
  assert.deepEqual(parse(partial, missing).read.fields.map(f => f.state), ['missing', 'unexamined']);
  const old = { ...data, build_id: PREVIOUS_READ_BUILD_ID };
  assert.throws(() => parseOfflineReceipt(JSON.stringify(old), { request: { ...r, session: data.session }, requestId: data.request_id, build: PREVIOUS_READ_BUILD_ID }), /allowed build/);
});

test('row receipt preserves UDS schema identity and explicitly incomplete identity under budget', () => {
  const r = request({ target: { kind: 'row', row_name: 'Example' }, propertyNames: ['Count'] });
  const data = receipt(r);
  data.read.target = { kind: 'row', object_path: data.asset, class_path: '/Script/Engine.DataTable', row_name: 'Example', row_struct: '/Game/Data/Row.Row', schema_identity: { is_user_defined_struct: true, identity_valid: true, struct_guid: '12345678123456781234567812345678', fields: [{ name: 'Count', guid: 'abcdefabcdefabcdefabcdefabcdefab', identity_valid: true }] } };
  data.read.fields = [field('Count', 'IntProperty', '0')];
  assert.equal(parse(data, r).read.target.schema_identity.identity_valid, true);
  data.complete_for_scope = false;
  data.read.budget_exhausted = true;
  data.read.target.schema_identity = { is_user_defined_struct: true, identity_valid: false, identity_complete: false, struct_guid: '12345678123456781234567812345678' };
  assert.equal(parse(data, r).read.target.schema_identity.identity_complete, false);
  data.read.budget_exhausted = false;
  assert.throws(() => parse(data, r), /identity budget/);
});

test('HTTP test endpoint receives normalized immutable property requests and returns the supplied fixture response', async t => {
  const root = await mkdtemp(resolve(tmpdir(), 'ue427-property-wire-'));
  assert.ok(isAbsolute(root) && root.startsWith(resolve(tmpdir(), 'ue427-property-wire-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = resolve(root, 'Fixture.uproject');
  await installTransport(t, project, 'property-session');
  const r = request({ project, session: 'property-session' });
  const controller = new AbortController();
  const pending = editorRequest(r, { signal: controller.signal });
  const handled = pending.catch(error => error);
  const mailbox = resolve(root, 'Saved', 'UE427EditorBridge');
  let wire;
  try {
    const deadline = Date.now() + 5000;
    while (!wire && Date.now() < deadline) {
      const names = await readdir(resolve(mailbox, 'requests')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      const published = names.find(name => name.endsWith('.json'));
      if (published) wire = JSON.parse(await readFile(resolve(mailbox, 'requests', published), 'utf8')).request;
      if (!wire) await new Promise(done => setTimeout(done, 5));
    }
    assert.ok(wire, 'isolated request published');
    assert.equal(wire.operation, 'read');
    assert.equal(wire.view, 'properties');
    assert.equal(wire.load_if_needed, false);
    assert.deepEqual(wire.target, { kind: 'object' });
    assert.deepEqual(wire.property_names, ['SRGB', 'LODBias']);
    assert.deepEqual(wire.read_budget, { max_depth: 8, max_elements: 2048, max_bytes: 262144 });
    const response = receipt(r, { project: wire.project, request_id: wire.request_id });
    const destination = resolve(mailbox, 'receipts', `${wire.request_id}.json`);
    await writeFile(`${destination}.tmp`, JSON.stringify(response));
    await rename(`${destination}.tmp`, destination);
    const result = await pending;
    assert.equal(result.report.read.fields[0].value, false);
    assert.equal(result.report.read.fields[1].value, '0');
    assert.equal(result.receiptPath, destination);
  } finally {
    controller.abort();
    await handled;
  }
});
