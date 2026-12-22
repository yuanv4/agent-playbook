import test from "node:test";
import assert from "node:assert/strict";
import { parseReceipt, requestPaths } from "../../tools/ue427/src/protocol.mjs";
import { makeRequest, makeReceipt, parseWith } from "../fixtures/support.mjs";
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';

test('request construction rejects invalid original arguments', () => {
  for (const bad of [{ project: 'relative.uproject' }, { asset: 'bad' }, { view: null }, { loadIfNeeded: null }, { session: '' }, { memberNames: ['A', 'a'] }]) {
    assert.throws(() => makeRequest({ ...bad }));
  }
});

const requestId = "3b12f1df-5232-4804-897e-917bf397618a";
const response = makeReceipt({ request_id: requestId, session: "session-A", status: "ready" });

test('World object path belongs to its package and has a nonempty object name', () => {
  const request = makeRequest({ operation: 'inspect', asset: '/Game/Map', view: 'world', loadIfNeeded: false });
  const receipt = makeReceipt({
    asset: '/Game/Map', view: 'world', build_id: BUILD_ID,
    report_version: 'ue427-world-report-v1', capabilities: ['editor_world_v1'],
    complete_for_scope: true, scope: 'current-editor-world-attached-levels-streaming-levels-valid-actors-owned-components-and-cached-world-transforms',
    limitations: ['No loading, spawning, or updates; not a runtime simulation.'],
    world: { object_path: '/Game/Map.Map', package_name: '/Game/Map', levels: [] },
  });
  for (const path of ['/Game/Map.Map', '/Game/Map.OtherWorld']) {
    const value = structuredClone(receipt); value.world.object_path = path;
    assert.equal(parseWith(value, request).world.object_path, path);
  }
  for (const path of ['/Game/Other.Map', '/Game/MapExtra.Map', '/Game/Map.', '/Game/Map']) {
    const value = structuredClone(receipt); value.world.object_path = path;
    assert.throws(() => parseWith(value, request), /World receipt/);
  }
});

test("each request has distinct request and receipt paths", () => {
  const a = requestPaths("C:/Fixture/Saved/UE427EditorBridge", requestId);
  const b = requestPaths("C:/Fixture/Saved/UE427EditorBridge", "4e312b30-6d2a-4c0f-85e1-3128c97feccc");
  assert.notEqual(a.request, b.request);
  assert.notEqual(a.receipt, b.receipt);
  assert.match(a.request, /requests/);
  assert.match(a.receipt, /receipts/);
});

test("rejects stale id, wrong project, and an explicitly mismatched session receipt", () => {
  const bound = makeRequest({ operation: "status", session: "session-A" });
  assert.throws(() => parseWith({ ...response, request_id: "d7ab7c49-b028-4e33-ae0a-cc78f4328974" }, bound, requestId), /request mismatch/);
  assert.throws(() => parseWith({ ...response, project: "C:/Other/Host.uproject" }, bound, requestId), /project mismatch/);
  assert.throws(() => parseWith({ ...response, session: "session-B" }, bound, requestId), /session mismatch/);
});

test("accepts status receipts without an expected session and matches it when provided", () => {
  assert.equal(parseWith(response, makeRequest({ operation: "status" }), requestId).session, "session-A");
  assert.equal(parseWith(response, makeRequest({ operation: "status", session: "session-A" }), requestId).session, "session-A");
});

test("member name filters require a supported report and retain unmatched names", () => {
  const expected = ["_CloseWBP", "OnClose"];
  const request = makeRequest({ operation: "inspect", loadIfNeeded: false, memberNames: expected });
  const filtered = { ...response, status: "ok", requested_member_names: expected, unmatched_member_names: ["OnClose"] };
  assert.deepEqual(parseWith(filtered, request, requestId).unmatched_member_names, ["OnClose"]);
  assert.throws(() => parseWith({ ...response, status: "ok" }, request, requestId), /不支持memberNames/);
  assert.throws(() => parseWith({ ...filtered, requested_member_names: ["other"] }, request, requestId), /不支持memberNames/);
});

test("full Blueprint rejects forbidden payload with readable structure error", () => {
  const request = makeRequest({ operation: "inspect", view: "full", loadIfNeeded: false });
  const receipt = { ...response, status: "ok", static_mesh: {} };
  assert.throws(() => parseWith(receipt, request, requestId), /Blueprint receipt structure/);
});

test("functions requests preserve valid native error receipts", () => {
  const request = makeRequest({ operation: "inspect", view: "functions", loadIfNeeded: false });
  for (const [status, error] of [["unsupported", "asset_not_loaded"], ["busy", "blueprint_compiling"], ["unsupported", "output_size_limit"]]) {
    const receipt = { ...response, status, error };
    assert.equal(parseWith(receipt, request, requestId).error, error);
  }
});

test("functions view requires a matching complete scoped response without graph or UMG data", () => {
  const functions = { ...response, status: "ok", view: "functions", complete_for_scope: true, generated_functions: [{ name: "Get_WorldMatch_Robot", flags: "0x1CC22000", parameters: [] }] };
  const request = makeRequest({ operation: "inspect", view: "functions", loadIfNeeded: false });
  assert.equal(parseWith(functions, request, requestId).generated_functions.length, 1);
  assert.throws(() => parseWith({ ...functions, view: "full" }, request, requestId), /不支持functions/);
  assert.throws(() => parseWith({ ...functions, graph_count: 11 }, request, requestId), /不支持functions/);
  // The same additive field is accepted when the request does not select the legacy view.
  assert.equal(parseWith({ ...functions, graph_count: 11 }, makeRequest({ operation: "inspect", loadIfNeeded: false }), requestId).view, "functions");
});

test("preserves additive graph-node identities while accepting legacy receipts", () => {
  const request = makeRequest({ operation: "inspect", loadIfNeeded: false });
  const legacy = parseWith(response, request, requestId);
  assert.equal(legacy.status, "ready");
  const identities = {
    ...response,
    status: "ok",
    capabilities: ["graph_node_identity_v1"],
    graphs: [{ nodes: [
      { function_identity: { reference: { member_name: "F" }, resolution: { state: "resolved", method: "loaded_class_name_lookup" }, declaration: { name: "F" } } },
      { macro_identity: { resolution: { state: "unresolved", method: "copied_graph_reference", reason: "graph_not_found" }, graph: null } },
    ] }],
  };
  assert.deepEqual(parseWith(identities, request, requestId).graphs, identities.graphs);
});

test('Blueprint graph node slots require matching counts, capability and current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const node = { path: '/Graph/Repeated' };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_graph_node_slots_v1'], graphs: [
    { node_slot_count: 4, null_node_count: 2, nodes: [node, node] },
    { node_slot_count: 0, null_node_count: 0, nodes: [] },
    { node_slot_count: 2, null_node_count: 2, nodes: [] },
  ] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; },
    ...['node_slot_count', 'null_node_count'].flatMap(key => [undefined, null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1].map(v => r => { r.graphs[0][key] = v; })),
    r => { r.graphs[0].node_slot_count = 3; }, r => { r.graphs[0].null_node_count = 1; },
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint graph node slots receipt invalid/);
  }
  for (const key of ['node_slot_count', 'null_node_count']) {
    const unannounced = { ...base, capabilities: [], graphs: [{ nodes: [], [key]: 0 }] };
    assert.throws(() => parseWith(unannounced, request, requestId), /Blueprint graph node slots receipt invalid/);
  }
  const legacy = { ...base, build_id: 'legacy', capabilities: [], graphs: [{ nodes: [{}] }] };
  assert.throws(() => parseWith(legacy, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got legacy\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: 'x'.repeat(129) }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: '旧版本' }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  const current = { ...legacy, build_id: BUILD_ID };
  assert.deepEqual(parseWith(current, request, requestId).graphs, current.graphs);
  const noBuild = { ...legacy }; delete noBuild.build_id;
  assert.deepEqual(parseWith(noBuild, request, requestId).graphs, noBuild.graphs);
});

test('Blueprint raw pin facts validate structure, counts, types and capability', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const pin = { is_trashed: false, owner_is_node: true, default_text_is_empty: true, default_object_is_null: false, raw_link_count: 1, links: ['peer'], link_identities: [{}] };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_raw_facts_v1'], graph_count: 1, node_count: 1, pin_count: 1, graphs: [{ nodes: [{ pin_slot_count: 2, null_pin_count: 1, pins: [pin] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.graphs; }, r => { r.graphs = [null]; },
    r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    ...['pin_slot_count', 'null_pin_count'].flatMap(key => [undefined, -1, 1.5, '1', null].map(v => r => { r.graphs[0].nodes[0][key] = v; })),
    r => { r.graphs[0].nodes[0].pin_slot_count = 1; }, r => { r.graphs[0].nodes[0].pins = null; },
    r => { r.graphs[0].nodes[0].pins[0] = null; },
    ...['is_trashed', 'owner_is_node', 'default_text_is_empty', 'default_object_is_null'].flatMap(key => [undefined, null, 0, 'false'].map(v => r => { r.graphs[0].nodes[0].pins[0][key] = v; })),
    ...[undefined, null, -1, 0.5, '1', 2].map(v => r => { r.graphs[0].nodes[0].pins[0].raw_link_count = v; }),
    r => { r.graphs[0].nodes[0].pins[0].links = []; }, r => { r.graphs[0].nodes[0].pins[0].link_identities = null; },
    ...['graph_count', 'node_count', 'pin_count'].map(key => r => { r[key] = 2; }),
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint pin raw facts receipt invalid/);
  }
  const legacy = { ...base, build_id: 'legacy', capabilities: [], graphs: [{ nodes: [{ pins: [{}] }] }] };
  assert.throws(() => parseWith(legacy, request, requestId), /receipt build mismatch/);
  const current = { ...legacy, build_id: BUILD_ID };
  assert.deepEqual(parseWith(current, request, requestId).graphs, current.graphs);
  const noBuild = { ...legacy }; delete noBuild.build_id;
  assert.deepEqual(parseWith(noBuild, request, requestId).graphs, noBuild.graphs);
  const unannouncedPin = structuredClone(legacy); unannouncedPin.graphs[0].nodes[0].pins[0].is_trashed = false;
  assert.throws(() => parseWith(unannouncedPin, request, requestId), /Blueprint pin raw facts receipt invalid/);
});

test('Blueprint user enabled state requires capability, boolean on every node, and current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_node_user_enabled_v1'], graphs: [{ nodes: [{ user_set_enabled_state: false }, { user_set_enabled_state: true }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { delete r.graphs[0].nodes[0].user_set_enabled_state; },
    ...[null, 0, 1, '', 'true', {}, []].map(value => r => { r.graphs[0].nodes[0].user_set_enabled_state = value; }),
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint node user enabled state receipt invalid/);
  }
  const legacy = { ...base, build_id: 'legacy', capabilities: [], graphs: [{ nodes: [{}] }] };
  assert.throws(() => parseWith(legacy, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got legacy\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: 'x'.repeat(129) }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: '旧版本' }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  const current = { ...legacy, build_id: BUILD_ID };
  assert.deepEqual(parseWith(current, request, requestId).graphs, current.graphs);
  const noBuild = { ...legacy }; delete noBuild.build_id;
  assert.deepEqual(parseWith(noBuild, request, requestId).graphs, noBuild.graphs);
});

test('Blueprint node comments require capability, complete strings, and current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const raw = '  中文\n"quoted" ' + 'x'.repeat(20000);
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_node_comment_v1'], graphs: [{ nodes: [{ node_comment: '' }, { node_comment: raw }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { delete r.graphs[0].nodes[0].node_comment; },
    ...[null, 1, false, {}, []].map(value => r => { r.graphs[0].nodes[0].node_comment = value; }),
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint node comment receipt invalid/);
  }
  const legacy = { ...base, build_id: 'legacy', capabilities: [], graphs: [{ nodes: [{}] }] };
  assert.throws(() => parseWith(legacy, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got legacy\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: 'x'.repeat(129) }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  assert.throws(() => parseWith({ ...legacy, build_id: '旧版本' }, request, requestId), new RegExp(`receipt build mismatch \\(expected ${BUILD_ID}, got invalid\\)`));
  const current = { ...legacy, build_id: BUILD_ID };
  assert.deepEqual(parseWith(current, request, requestId).graphs, current.graphs);
  const noBuild = { ...legacy }; delete noBuild.build_id;
  assert.deepEqual(parseWith(noBuild, request, requestId).graphs, noBuild.graphs);
});

test('Blueprint pin text snapshots are strict, optional, and tied to the current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const pin = { autogenerated_default_value: '', default_text: { display: '', export_text: '' } };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_text_snapshot_v1'], graphs: [{ nodes: [{ pins: [pin, { autogenerated_default_value: 'baseline', default_text: { display: 'Hello', export_text: 'NSLOCTEXT(...)' } }] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0].pins = null; },
    r => { r.graphs[0].nodes[0].pins[0] = null; },
    ...['autogenerated_default_value', 'default_text'].map(key => r => { delete r.graphs[0].nodes[0].pins[0][key]; }),
    r => { r.graphs[0].nodes[0].pins[0].autogenerated_default_value = 0; },
    ...[null, [], {}, { display: '', export_text: 1 }, { display: 1, export_text: '' }, { display: '', export_text: '', extra: true }].map(value => r => { r.graphs[0].nodes[0].pins[0].default_text = value; }),
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint pin text snapshot receipt invalid/);
  }
  const legacy = structuredClone(base); legacy.capabilities = []; legacy.graphs[0].nodes[0].pins = [{}];
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  for (const key of ['autogenerated_default_value', 'default_text']) {
    const partial = structuredClone(legacy); partial.graphs[0].nodes[0].pins[0][key] = pin[key];
    assert.throws(() => parseWith(partial, request, requestId), /Blueprint pin text snapshot receipt invalid/);
  }
});

test('Blueprint pin member reference snapshots require capability and current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const ref = { parent_path: '/Script/Example', name: 'Unresolved', guid: '00000001000000020000000300000004' };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_member_reference_v1'], graphs: [{ nodes: [{ pins: [
    { subcategory_member_reference: ref }, { subcategory_member_reference: { parent_path: null, name: null, guid: null } },
  ] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.graphs; }, r => { r.graphs = [null]; },
    r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0].pins = null; },
    r => { r.graphs[0].nodes[0].pins[0] = null; },
    r => { delete r.graphs[0].nodes[0].pins[0].subcategory_member_reference; },
    ...['parent_path', 'name', 'guid'].map(k => r => { delete r.graphs[0].nodes[0].pins[0].subcategory_member_reference[k]; }),
    ...[{ parent_path: '', name: null, guid: null }, { parent_path: null, name: 'None', guid: null },
      { parent_path: null, name: null, guid: '0'.repeat(32) }, { parent_path: null, name: null, guid: 'invalid' },
      { parent_path: null, name: null, guid: null, extra: 1 }].map(ref => r => { r.graphs[0].nodes[0].pins[0].subcategory_member_reference = ref; }),
    r => { r.capabilities = []; },
  ]) {
    const invalid = structuredClone(base); mutate(invalid);
    assert.throws(() => parseWith(invalid, request, requestId), /Blueprint pin member reference receipt invalid/);
  }
  const legacy = structuredClone(base); legacy.capabilities = []; delete legacy.graphs[0].nodes[0].pins[0].subcategory_member_reference; delete legacy.graphs[0].nodes[0].pins[1].subcategory_member_reference;
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
});

test('Blueprint graph state follows receipt capability and requires current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_graph_state_v1'], graphs: [{ nodes: [
    { desired_enabled_state: 'enabled', pins: [{ is_orphaned: false }, { is_orphaned: true }] },
    { desired_enabled_state: 'disabled', pins: [] }, { desired_enabled_state: 'development_only', pins: [] },
  ] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { delete r.graphs[0].nodes[0].desired_enabled_state; }, r => { r.graphs[0].nodes[0].desired_enabled_state = 'unknown'; },
    r => { r.graphs[0].nodes[0].pins = null; }, r => { delete r.graphs[0].nodes[0].pins[0].is_orphaned; },
    r => { r.graphs[0].nodes[0].pins[0].is_orphaned = 'false'; }, r => { r.graphs[0].nodes[0].pins[0] = null; },
    r => { r.capabilities = []; },
  ]) { const r = structuredClone(base); mutate(r); assert.throws(() => parseWith(r, request, requestId), /graph state/); }
  const legacy = { ...base, capabilities: [], graphs: [{ nodes: [{ pins: [{}] }] }] };
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  const orphanOnly = structuredClone(legacy); orphanOnly.graphs[0].nodes[0].pins[0].is_orphaned = false;
  assert.throws(() => parseWith(orphanOnly, request, requestId), /graph state/);
});

test('Blueprint pin default flags are independent, strictly typed, and bound to the current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const keys = ['default_value_is_read_only', 'default_value_is_ignored'];
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_default_flags_v1'], graphs: [{ nodes: [{ pins: [
    { default_value_is_read_only: false, default_value_is_ignored: false },
    { default_value_is_read_only: true, default_value_is_ignored: false },
    { default_value_is_read_only: false, default_value_is_ignored: true },
    { default_value_is_read_only: true, default_value_is_ignored: true },
  ] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'UE427EditorBridge-0.10.0-blueprint-pin-flags-v1'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { r.graphs[0].nodes[0].pins = null; }, r => { r.graphs[0].nodes[0].pins[0] = null; },
    ...keys.flatMap(key => [r => { delete r.graphs[0].nodes[0].pins[0][key]; }, ...[null, 'false', 0, 1].map(value => r => { r.graphs[0].nodes[0].pins[0][key] = value; })]),
    r => { r.capabilities = []; },
  ]) { const r = structuredClone(base); mutate(r); assert.throws(() => parseWith(r, request, requestId), /pin default flags/); }
  const legacy = { ...base, capabilities: [], graphs: [{ nodes: [{ pins: [{}] }] }] };
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  for (const key of keys) {
    const r = structuredClone(legacy); r.graphs[0].nodes[0].pins[0][key] = false;
    assert.throws(() => parseWith(r, request, requestId), /pin default flags/);
  }
  const all = structuredClone(base);
  all.capabilities.push('blueprint_pin_flags_v1', 'blueprint_graph_state_v1');
  all.graphs[0].nodes[0].desired_enabled_state = 'enabled';
  for (const pin of all.graphs[0].nodes[0].pins) Object.assign(pin, { is_orphaned: false, hidden: false, not_connectable: false });
  assert.deepEqual(parseWith(all, request, requestId).graphs, all.graphs);
});

test('Blueprint top-level pin type flags are independent of map terminal and require capability and build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const keys = ['is_weak_pointer', 'is_uobject_wrapper'];
  const terminal = { category: 'object', subcategory: '', subcategory_object: { state: 'null', path: null }, is_const: false, is_weak_pointer: true, is_uobject_wrapper: false };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_type_flags_v1', 'blueprint_map_value_type_v1'], graphs: [{ nodes: [{ pins: [
    { container: 0, map_value_type: null, is_weak_pointer: false, is_uobject_wrapper: false },
    { container: 1, map_value_type: null, is_weak_pointer: true, is_uobject_wrapper: false },
    { container: 2, map_value_type: null, is_weak_pointer: false, is_uobject_wrapper: true },
    { container: 3, map_value_type: terminal, is_weak_pointer: true, is_uobject_wrapper: true },
  ] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  const mutations = [
    r => { r.build_id = 'UE427EditorBridge-0.10.0-blueprint-map-value-v1'; }, r => { delete r.build_id; },
    r => { delete r.graphs; }, r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; },
    r => { r.graphs[0].nodes[0] = null; }, r => { r.graphs[0].nodes[0].pins = null; },
    r => { r.graphs[0].nodes[0].pins[0] = null; },
    ...keys.flatMap(key => [r => { delete r.graphs[0].nodes[0].pins[0][key]; }, ...[null, 'false', 0, 1].map(value => r => { r.graphs[0].nodes[0].pins[0][key] = value; })]),
    r => { r.capabilities = ['blueprint_map_value_type_v1']; },
  ];
  for (const mutate of mutations) { const r = structuredClone(base); mutate(r); assert.throws(() => parseWith(r, request, requestId)); }
  const legacy = { ...base, capabilities: ['blueprint_map_value_type_v1'], graphs: [{ nodes: [{ pins: [{ container: 3, map_value_type: terminal }] }] }] };
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  for (const key of keys) { const r = structuredClone(legacy); r.graphs[0].nodes[0].pins[0][key] = false; assert.throws(() => parseWith(r, request, requestId), /pin type flags/); }
  const independent = structuredClone(base);
  independent.capabilities = ['blueprint_pin_type_flags_v1'];
  for (const pin of independent.graphs[0].nodes[0].pins) delete pin.map_value_type;
  assert.deepEqual(parseWith(independent, request, requestId).graphs, independent.graphs);
});

test('Blueprint map value type requires capability, exact state and path types, and current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const terminal = { category: 'object', subcategory: '', subcategory_object: { state: 'valid', path: '/Script/CoreUObject.Object' }, is_const: true, is_weak_pointer: false, is_uobject_wrapper: true };
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_map_value_type_v1'], graphs: [{ nodes: [{ pins: [
    { container: 0, map_value_type: null }, { container: 1, map_value_type: null }, { container: 2, map_value_type: null },
    { container: 3, map_value_type: terminal },
    { container: 3, map_value_type: { ...terminal, subcategory_object: { state: 'null', path: null } } },
    { container: 3, map_value_type: { ...terminal, subcategory_object: { state: 'invalid', path: null } } },
  ] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  const mutations = [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { r.graphs[0].nodes[0].pins = null; }, r => { r.graphs[0].nodes[0].pins[0] = null; },
    r => { delete r.graphs[0].nodes[0].pins[0].map_value_type; }, r => { r.graphs[0].nodes[0].pins[0].map_value_type = {}; },
    r => { r.graphs[0].nodes[0].pins[0].container = 4; }, r => { delete r.graphs[0].nodes[0].pins[0].container; },
    r => { r.graphs[0].nodes[0].pins[3].map_value_type = null; }, r => { r.capabilities = []; },
    ...['category', 'subcategory', 'is_const', 'is_weak_pointer', 'is_uobject_wrapper', 'subcategory_object'].map(key => r => { delete r.graphs[0].nodes[0].pins[3].map_value_type[key]; }),
    ...['category', 'subcategory'].map(key => r => { r.graphs[0].nodes[0].pins[3].map_value_type[key] = null; }),
    ...['is_const', 'is_weak_pointer', 'is_uobject_wrapper'].map(key => r => { r.graphs[0].nodes[0].pins[3].map_value_type[key] = 1; }),
    ...[{ state: 'valid', path: null }, { state: 'valid', path: '' }, { state: 'null', path: '/X' }, { state: 'invalid', path: '/X' }, { state: 'other', path: null }, { state: 'null' }, { path: null }].map(object => r => { r.graphs[0].nodes[0].pins[3].map_value_type.subcategory_object = object; }),
  ];
  for (const mutate of mutations) { const r = structuredClone(base); mutate(r); assert.throws(() => parseWith(r, request, requestId), /map value type/); }
  const legacy = { ...base, capabilities: [], graphs: [{ nodes: [{ pins: [{ container: 3 }] }] }] };
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  legacy.graphs[0].nodes[0].pins[0].map_value_type = null;
  assert.throws(() => parseWith(legacy, request, requestId), /map value type/);
});

test('Blueprint pin flags are independent, strictly typed, and bound to the current build', () => {
  const request = makeRequest({ operation: 'inspect', loadIfNeeded: false });
  const base = { ...response, status: 'ok', build_id: BUILD_ID, capabilities: ['blueprint_pin_flags_v1'], graphs: [{ nodes: [{ pins: [
    { hidden: false, not_connectable: false }, { hidden: true, not_connectable: false },
    { hidden: false, not_connectable: true }, { hidden: true, not_connectable: true },
  ] }] }] };
  assert.deepEqual(parseWith(base, request, requestId).graphs, base.graphs);
  for (const mutate of [
    r => { r.build_id = 'old'; }, r => { delete r.build_id; }, r => { delete r.graphs; },
    r => { r.graphs = [null]; }, r => { r.graphs[0].nodes = null; }, r => { r.graphs[0].nodes[0] = null; },
    r => { r.graphs[0].nodes[0].pins = null; }, r => { r.graphs[0].nodes[0].pins[0] = null; },
    ...['hidden', 'not_connectable'].flatMap(key => [
      r => { delete r.graphs[0].nodes[0].pins[0][key]; },
      ...[null, 'false', 0, 1].map(value => r => { r.graphs[0].nodes[0].pins[0][key] = value; }),
    ]),
    r => { r.capabilities = []; },
  ]) { const r = structuredClone(base); mutate(r); assert.throws(() => parseWith(r, request, requestId), /pin flags/); }
  const legacy = { ...base, capabilities: [], graphs: [{ nodes: [{ pins: [{}] }] }] };
  assert.deepEqual(parseWith(legacy, request, requestId).graphs, legacy.graphs);
  for (const key of ['hidden', 'not_connectable']) {
    const r = structuredClone(legacy); r.graphs[0].nodes[0].pins[0][key] = false;
    assert.throws(() => parseWith(r, request, requestId), /pin flags/);
  }
  const both = structuredClone(base);
  both.capabilities.push('blueprint_graph_state_v1');
  both.graphs[0].nodes[0].desired_enabled_state = 'enabled';
  for (const pin of both.graphs[0].nodes[0].pins) pin.is_orphaned = false;
  assert.deepEqual(parseWith(both, request, requestId).graphs, both.graphs);
});

test("loading requires a capable native with matching echo and accepts loaded or newly loaded assets", () => {
  const expected = makeRequest({ operation: "inspect", loadIfNeeded: true });
  const receipt = { ...response, status: "ok", capabilities: ["load_if_needed_v1"], load_if_needed: true, was_loaded: true, loaded_by_request: false };
  const parse = (extra, target = expected) => parseWith({ ...receipt, ...extra }, target, requestId);
  assert.equal(parse({}).was_loaded, true);
  assert.equal(parse({ was_loaded: false, loaded_by_request: true }).loaded_by_request, true);
  assert.throws(() => parse({ capabilities: [] }), /upgrade required/);
  for (const key of ["load_if_needed", "was_loaded", "loaded_by_request"]) {
    for (const invalid of [undefined, null, "true", 1]) assert.throws(() => parse({ [key]: invalid }), /upgrade required/);
  }
  assert.throws(() => parse({ load_if_needed: false }), /mismatch/);
  for (const flags of [{ was_loaded: true, loaded_by_request: true }, { was_loaded: false, loaded_by_request: false }]) {
    assert.throws(() => parse(flags), /inconsistent/);
  }
  assert.equal(parse({ load_if_needed: false }, makeRequest({ operation: "inspect", loadIfNeeded: false })).was_loaded, true);
  assert.throws(() => parse({ load_if_needed: false, was_loaded: false, loaded_by_request: true }, makeRequest({ operation: "inspect", loadIfNeeded: false })), /inconsistent/);
});

test("loaded-only accepts legacy but validates partial or advertised loading metadata", () => {
  const expected = makeRequest({ operation: "inspect", loadIfNeeded: false });
  const legacy = { ...response, status: "ok" };
  assert.equal(parseWith(legacy, expected, requestId).status, "ok");
  assert.throws(() => parseWith({ ...legacy, was_loaded: true }, expected, requestId), /^Error: (?!undefined\b).*loading flags/);
  assert.throws(() => parseWith({ ...legacy, capabilities: ["load_if_needed_v1"] }, expected, requestId), /loading flags/);
  const nativeError = { ...response, status: "unsupported", error: "asset_not_loaded" };
  assert.equal(parseWith(nativeError, makeRequest({ operation: "inspect", loadIfNeeded: true }), requestId).error, "asset_not_loaded");
});

test("rejects non-UUID ids and malformed JSON", () => {
  assert.throws(() => requestPaths("C:/Fixture/Saved", "../../receipt"), /UUID/);
  assert.throws(() => parseWith("{", makeRequest({ operation: "status" }), requestId), SyntaxError);
});
