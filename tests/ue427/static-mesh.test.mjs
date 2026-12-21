import { planRead } from '../../tools/ue427/src/reading/reader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequest, publicRequest } from '../../tools/ue427/src/request.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { installTransport } from '../fixtures/support-v2-transport.mjs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import os from 'node:os';
import { summarize } from '../../tools/ue427/src/presentation.mjs';
import { MAX_MODEL_BYTES } from '../../tools/ue427/src/contract/wire.mjs';
import { BUILD_ID, makeReceipt, mount, parseWith, project, tool } from '../fixtures/support.mjs';

const asset = '/Game/Mesh';
const request = (loadIfNeeded = true) => createRequest({ project, operation: 'inspect', asset, view: 'static_mesh', loadIfNeeded });
const flags = { enable_collision: true, cast_shadow: false, visible_in_ray_tracing: true, force_opaque: false };
const section = (section_index, material_index, authored_entry_key) => ({
  section_index, material_index, first_index: 3, num_triangles: 2,
  min_vertex_index: 0, max_vertex_index: 6, ...flags,
  material_slot_valid: material_index >= 0 && material_index < 3, authored_entry_key,
});
const receipt = () => makeReceipt({
  asset, view: 'static_mesh', build_id: BUILD_ID,
  report_version: 'ue427-static-mesh-report-v1', capabilities: ['static_mesh_inspect_v1', 'load_if_needed_v1'],
  asset_class: '/Script/Engine.StaticMesh', dirty: false,
  asset_kind: 'static_mesh', complete_for_scope: true, scope: 'static-mesh-material-slots-authored-section-map-and-existing-render-lod-sections',
  limitations: ['No runtime rendering'], load_if_needed: true, was_loaded: true, loaded_by_request: false,
  static_mesh: {
    materials: [
      { index: 0, slot_name: 'Body', imported_slot_name: 'Original', material: { state: 'valid', path: '/Game/M.M' } },
      { index: 1, slot_name: '', imported_slot_name: '', material: { state: 'null', path: null } },
      { index: 2, slot_name: 'Broken', imported_slot_name: 'Broken', material: { state: 'invalid', path: null } },
    ],
    section_info_map: [
      { key: 2, lod_index: 0, section_index: 2, material_index: 0, ...flags },
      { key: 65538, lod_index: 1, section_index: 2, material_index: -1, ...flags },
      { key: 196613, lod_index: 3, section_index: 5, material_index: 99, ...flags },
    ],
    render_data: { state: 'available', lods: [
      { lod_index: 0, sections: [section(0, 1, null), section(1, 1, null), section(2, 0, 2)] },
      { lod_index: 1, sections: [section(0, 1, null), section(1, 1, null), section(2, -1, 65538)] },
      { lod_index: 2, sections: [section(0, 1, null), section(1, 1, null), section(2, 99, null)] },
      { lod_index: 3, sections: [section(0, 1, null), section(1, 1, null), section(2, 1, null), section(3, 1, null), section(4, 1, null), section(5, 2, 196613)] },
    ] },
  },
});
const parse = value => parseWith(value, request());

test('static mesh preserves sparse authored keys, exact matches, invalid indices and independent material states', () => {
  const value = receipt();
  const parsed = parse(value);
  assert.deepEqual(parsed.static_mesh, value.static_mesh);
  assert.equal(parsed.static_mesh.render_data.lods[2].sections[2].authored_entry_key, null);
  assert.equal(parsed.static_mesh.render_data.lods[2].sections[2].material_slot_valid, false);
  assert.equal(parsed.static_mesh.render_data.lods[3].sections[5].material_slot_valid, true);
});

test('render data unavailability is explicitly incomplete and requires empty lods', () => {
  const value = receipt();
  value.static_mesh.render_data = { state: 'unavailable', lods: [] };
  value.complete_for_scope = false;
  assert.deepEqual(parse(value).static_mesh.render_data, { state: 'unavailable', lods: [] });
  for (const mutate of [
    r => { r.complete_for_scope = true; },
    r => { r.static_mesh.render_data.lods = [{ lod_index: 0, sections: [] }]; },
    r => { r.static_mesh.render_data.state = 'unknown'; },
  ]) { const invalid = structuredClone(value); mutate(invalid); assert.throws(() => parse(invalid)); }
  const available = receipt(); available.complete_for_scope = false;
  assert.throws(() => parse(available));
});

test('rejects malformed maps, out-of-range fields and fabricated mappings', () => {
  for (const mutate of [
    r => { r.static_mesh.section_info_map.reverse(); },
    r => { r.static_mesh.section_info_map[1].key = 2; },
    r => { r.static_mesh.section_info_map[0].key = -1; },
    r => { r.static_mesh.section_info_map[0].key = 4294967296; },
    r => { r.static_mesh.section_info_map[1].lod_index = 0; },
    r => { r.static_mesh.section_info_map[0].section_index = 1; },
    r => { r.static_mesh.section_info_map[0].material_index = 2147483648; },
    r => { r.static_mesh.render_data.lods[2].sections[2].authored_entry_key = 2; },
    r => { r.static_mesh.render_data.lods[1].sections[2].authored_entry_key = null; },
    r => { r.static_mesh.render_data.lods[0].sections[0].material_slot_valid = false; },
    r => { r.static_mesh.render_data.lods[1].sections[2].material_slot_valid = true; },
    r => { r.static_mesh.render_data.lods[0].sections[0].num_triangles = -1; },
    r => { r.static_mesh.render_data.lods[0].sections[0].first_index = 4294967296; },
    r => { r.static_mesh.render_data.lods[0].sections[0].cast_shadow = 1; },
    r => { r.static_mesh.materials[1].index = 2; },
    r => { r.static_mesh.materials[0].material.path = null; },
    r => { r.static_mesh.materials[1].material.path = '/Game/M.M'; },
    r => { r.static_mesh.materials[2].material.path = '/Game/M.M'; },
    r => { r.static_mesh.materials[0].material.state = 'other'; },
  ]) { const value = receipt(); mutate(value); assert.throws(() => parse(value)); }
});

test('request rejects filters and receipt rejects other views and foreign payloads', () => {
  assert.throws(() => planRead({ project, target: asset, content: 'static_mesh' }), /StaticMesh.*disabled/i);
  for (const key of ['memberNames', 'propertyNames', 'rowNames', 'sections', 'objectPaths']) {
    assert.throws(() => createRequest({ project, operation: 'inspect', asset, view: 'static_mesh', loadIfNeeded: true, [key]: ['X'] }));
  }
  for (const patch of [
    { view: 'material' }, { report_version: 'ue427-material-report-v1' },
    { asset_kind: 'material' }, { capabilities: ['load_if_needed_v1'] },
    { static_mesh: null }, { static_mesh: [] }, { material: {} }, { data: {} },
    { world: {} }, { defaults: {} }, { graphs: [] }, { requested_property_names: [] },
  ]) assert.throws(() => parse({ ...receipt(), ...patch }));
  const materialRequest = createRequest({ project, operation: 'inspect', asset, view: 'material', loadIfNeeded: true });
  assert.throws(() => parseWith(receipt(), materialRequest));
});

test('full receipt is preserved while the model summary stays within byte budget', () => {
  const value = receipt();
  value.static_mesh.materials[0].slot_name = '界'.repeat(20000);
  assert.equal(parse(value).static_mesh.materials[0].slot_name, '界'.repeat(20000));
  const text = summarize({ report: value, receiptPath: 'receipt', elapsedMs: 1 }, { operation: 'inspect', view: 'static_mesh' });
  const summary = JSON.parse(text);
  assert.ok(Buffer.byteLength(text, 'utf8') <= MAX_MODEL_BYTES);
  assert.equal(summary.receiptPath, 'receipt');
  assert.equal(summary.static_mesh.omitted, true);
});

test('branded static mesh request is rejected before mailbox creation while normal inspect publishes', async t => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue-static-mesh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const localProject = resolve(root, 'Test.uproject');
  const disabled = createRequest({ project: localProject, operation: 'inspect', asset, view: 'static_mesh' });
  await assert.rejects(editorRequest(disabled), { message: 'static_mesh_inspection_disabled_pending_synchronization' });
  assert.deepEqual(await readdir(root), []);
  await installTransport(t, localProject);
  const controller = new AbortController();
  const pending = editorRequest(createRequest({ project: localProject, operation: 'inspect', asset, loadIfNeeded: false }), { signal: controller.signal });
  const rejection = assert.rejects(pending, /cancelled/);
  const dir = resolve(root, 'Saved', 'UE427EditorBridge', 'requests');
  let files = [];
  for (let i = 0; i < 300 && !files.length; i++) {
    files = (await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; })).filter(name => name.endsWith('.json'));
    if (!files.length) await new Promise(done => setTimeout(done, 10));
  }
  assert.equal(files.length, 1);
  controller.abort();
  await rejection;
});

for (const preset of ['read-only', 'workspace-write', 'danger-full-access', 'auto']) {
  test(`${preset} rejects static mesh before approval or bridge contact`, async () => {
    const calls = [];
    const mounted = mount('allowed-once', {
      async manageBridge() { calls.push('manage'); },
      async editorRequest() { calls.push('mailbox'); },
    }, preset);
    const inspect = tool(mounted, 'ue427_read');
    assert.equal(inspect.parameters.properties.content.enum.includes('static_mesh'), true);
    for (const exec of [{ agent: { session: {} } }, {}]) {
      await assert.rejects(inspect.execute({ project, target: asset, content: 'static_mesh' }, exec), /StaticMesh.*disabled/i);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(mounted.requests, []);
  });
}
