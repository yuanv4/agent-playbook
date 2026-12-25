import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OPS_DOMAINS } from '../../src/ops/ops-builder.mjs';
import { BLUEPRINT_DELETE_NODES_CAPABILITY, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY, BUILD_ID, MAX_REQUEST_BYTES, VIEW_CONTRACTS, RUNTIME_IDENTITY_CAPABILITY, DIRTY_PACKAGES_CAPABILITY, OPERATION_CAPABILITIES } from '../../src/contract/wire.mjs';

// Cross-language parity for the mailbox wire contract. The JS table is the host's
// single source. Native capabilities come from ViewContract.cpp and OpsHost.cpp.
// If either side grows a new view/version/capability,
// this test fails before the two can drift apart silently.
const dir = fileURLToPath(new URL('../../native/UE427EditorBridge/Source/UE427EditorBridge/', import.meta.url));
const contract = readFileSync(`${dir}ViewContract.cpp`, 'utf8');
const limits = readFileSync(new URL('../../native/Shared/BridgeUtils.h', import.meta.url), 'utf8');

const hasWireLiteral = (value) => contract.includes(`TEXT("${value}")`);

test('build id and request byte limit agree across languages', () => {
  assert.ok(contract.includes(`TEXT("${BUILD_ID}")`));
  const nativeLimit = /MaxRequestBytes\s*=\s*(\d+)\s*\*\s*(\d+)/.exec(limits);
  assert.ok(nativeLimit, 'native request limit constant');
  assert.equal(Number(nativeLimit[1]) * Number(nativeLimit[2]), MAX_REQUEST_BYTES);
});

test('every JS view contract has its native envelope counterpart', () => {
  for (const [key, view] of Object.entries(VIEW_CONTRACTS)) {
    if (view.disabled) continue;
    const [operation, viewName] = key.split('/');
    if (operation === 'inspect_niagara') assert.ok(contract.includes('inspect_niagara'), key);
    else assert.ok(contract.includes(`TEXT("${viewName}")`), `${key} view name`);
    if (view.reportVersion) assert.ok(hasWireLiteral(view.reportVersion), `${key} report version`);
    for (const capability of view.receiptCapabilities) assert.ok(hasWireLiteral(capability), `${key} receipt capability ${capability}`);
    for (const capability of view.liveCapabilities) assert.ok(hasWireLiteral(capability), `${key} live capability ${capability}`);
  }
});

/**
 * Parse `FindViewContract` itself so each operation/view is checked against its own
 * native branch. Whole-file includes cannot catch a scope literal wired to the wrong
 * view; this maps the branch that the dispatcher would actually take.
 */
const contractFunction = (() => {
  const start = contract.indexOf('bool FindViewContract(');
  const end = /\r?\n\}\r?\n/g;
  end.lastIndex = start;
  const match = end.exec(contract);
  assert.ok(start >= 0 && match, 'FindViewContract definition found');
  return contract.slice(start, match.index);
})();

const namedScopeLiterals = new Map(
  [...contract.matchAll(/const TCHAR\* const (\w+)\s*=\s*TEXT\("([^"]*)"\);/g)].map((match) => [match[1], match[2]]),
);

const resolveScopeExpression = (expression) => {
  const literal = /^TEXT\("([^"]*)"\)$/.exec(expression);
  return literal ? literal[1] : namedScopeLiterals.get(expression);
};

const scopeAssignedIn = (chunk) => {
  const match = /Out\.Scope\s*=\s*(TEXT\("[^"]*"\)|[A-Za-z_]\w*)\s*;/.exec(chunk) ||
    /FillBlueprintContract\(\s*Out\s*,\s*(TEXT\("[^"]*"\)|[A-Za-z_]\w*)/.exec(chunk);
  assert.ok(match, 'native branch assigns a scope');
  return resolveScopeExpression(match[1]);
};

/** Native scope wired by the FindViewContract branch for this (operation, view). */
function nativeScopeFor(operation, view) {
  const operationBranch = (() => {
    const match = new RegExp(`if \\(Operation == TEXT\\("${operation}"\\)\\)`).exec(contractFunction);
    assert.ok(match, `native operation branch ${operation}`);
    const rest = contractFunction.slice(match.index);
    const next = /\r?\n    if \(Operation == TEXT\(/.exec(rest);
    return next ? rest.slice(0, next.index) : rest;
  })();
  if (operation !== 'inspect') return scopeAssignedIn(operationBranch);
  const viewMatch = new RegExp(`if \\(View == TEXT\\("${view}"\\)\\)`).exec(operationBranch);
  assert.ok(viewMatch, `native inspect view branch ${view}`);
  const chunk = operationBranch.slice(viewMatch.index);
  const returned = chunk.indexOf('return true;');
  return scopeAssignedIn(returned >= 0 ? chunk.slice(0, returned) : chunk);
}

test('FindViewContract maps each view to the exact JS contract scope', () => {
  const scopesByView = new Map();
  for (const [key, view] of Object.entries(VIEW_CONTRACTS)) {
    // Static mesh stays disabled pending AssetRegistry synchronization: the native
    // dispatcher has no branch for it, so only the JS payload validator pins its scope.
    if (key === 'inspect/static_mesh') {
      assert.equal(view.disabled, true);
      continue;
    }
    const [operation, viewName] = key.split('/');
    const nativeScope = nativeScopeFor(operation, viewName);
    assert.ok(typeof nativeScope === 'string' && nativeScope.trim(), `${key} native scope`);
    scopesByView.set(key, nativeScope);
    if (view.scope !== undefined) assert.equal(nativeScope, view.scope, `${key} scope parity`);
    else assert.equal(view.requiresScope, false, `${key} only legacy views may omit an exact scope`);
  }
  // Legacy full/functions stay optional in the host contract, but their native
  // scopes are still distinct and must not be claimed by another view.
  const declaredScopes = Object.entries(VIEW_CONTRACTS)
    .filter(([, view]) => view.scope !== undefined)
    .map(([, view]) => view.scope);
  assert.equal(new Set(declaredScopes).size, declaredScopes.length, 'JS scopes are unique');
  for (const [key, nativeScope] of scopesByView) {
    if (VIEW_CONTRACTS[key].scope === undefined) assert.equal(declaredScopes.includes(nativeScope), false, `${key} legacy scope is unclaimed`);
  }
});

test('native announces no capability the JS contract does not know', () => {
  const announced = new Set([...contract.matchAll(/TEXT\("([a-z][a-z0-9_]*_v\d+)"\)/g)].map((match) => match[1]));
  const domains = readFileSync(dir + 'OpsHost.cpp', 'utf8').split('const FDomain Domains[] = {')[1].split('\n};')[0];
  const dynamic = [...domains.matchAll(/TEXT\("(\w+_v\d+)"\)/g)].map(m => m[1]);
  assert.deepEqual(dynamic, Object.values(OPS_DOMAINS).flatMap(d => d.capabilities));
  for (const capability of dynamic) {
    assert.equal(announced.has(capability), false, 'kernel advertises ' + capability);
    announced.add(capability);
  }
  for (const capability of Object.values(OPERATION_CAPABILITIES)) assert.ok(announced.has(capability), capability);
  const retired = ['datatable_scalar_edit_v1', 'blueprint_float_default_edit_v1', 'blueprint_bool_default_edit_v1', 'blueprint_int_default_edit_v1', 'blueprint_edit_v1', 'widget_tree_edit_v1', 'widget_click_event_v1'];
  for (const capability of retired) assert.equal(announced.has(capability), false, capability);
  assert.ok(announced.has(OPERATION_CAPABILITIES.data_batch));
  const editCapabilities = ['blueprint_unlua_bind_v1', BLUEPRINT_DELETE_NODES_CAPABILITY, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY];
  const known = new Set([RUNTIME_IDENTITY_CAPABILITY, DIRTY_PACKAGES_CAPABILITY, ...editCapabilities, ...Object.values(OPERATION_CAPABILITIES), ...Object.values(VIEW_CONTRACTS).flatMap((view) => [...view.receiptCapabilities, ...view.liveCapabilities, ...(view.optionalCapabilities ?? [])])]);
  assert.equal(announced.has('static_mesh_inspect_v1'), false);
  assert.ok(announced.has(RUNTIME_IDENTITY_CAPABILITY), 'optional runtime identity capability is announced');
  for (const capability of editCapabilities) assert.ok(announced.has(capability), `missing native capability ${capability}`);
  for (const capability of announced) assert.ok(known.has(capability), `unexpected native capability ${capability}`);
});

test('Blueprint batch receipts advertise optional capabilities only for their operation types', () => {
  const entry = readFileSync(new URL('../../native/OpsModules/BlueprintOps/BlueprintOpsEntry.cpp', import.meta.url), 'utf8');
  const run = entry.slice(entry.indexOf('bool RunRequest('));
  const batch = run.slice(run.indexOf('TEXT("blueprint_batch")'), run.indexOf('ExecuteBlueprintBatch('));
  assert.ok(batch.includes('TEXT("' + OPERATION_CAPABILITIES.blueprint_batch + '")'));
  const conditional = [...batch.matchAll(/IsType<(\w+)>\(\)[^;]*;[^;]*Capabilities\.Add\([^\n]*TEXT\("(\w+)"\)/g)];
  assert.deepEqual(conditional.map(([, type, cap]) => [type, cap]), [
    ['FBatchUnLuaBind', 'blueprint_unlua_bind_v1'], ['FBatchDeleteNodes', BLUEPRINT_DELETE_NODES_CAPABILITY],
    ['FBatchWidgetSetVariable', WIDGET_SET_VARIABLE_CAPABILITY],
    ['FBatchWidgetAnimationPlaybackRange', WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY],
  ]);
});

test('Ops kernel v21 alone authorizes live reads while 0.13 remains replayable', async () => {
  const { BLUEPRINT_RECEIPT_BUILDS, OPERATION_EFFECTS } = await import('../../src/contract/wire.mjs');
  const { isCompatibleBridge } = await import('../../src/bridge-compatibility.js');
  const old = 'UE427EditorBridge-0.13.0-cpp-query-v1';
  assert.equal(BUILD_ID, 'UE427EditorBridge-0.14.0-ops-v1');
  assert.ok(BLUEPRINT_RECEIPT_BUILDS.includes(old));
  assert.equal(isCompatibleBridge({ status: 'ready', build_id: old, capabilities: ['ops_pack_v1'] }), false);
  assert.equal(OPERATION_EFFECTS.ops_reload, 'write');
  assert.ok(hasWireLiteral(OPERATION_CAPABILITIES.ops_reload));
  assert.equal(JSON.parse(readFileSync(dir + '../../UE427EditorBridge.uplugin')).Version, 21);
});
