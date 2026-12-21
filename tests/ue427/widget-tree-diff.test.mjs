import test from 'node:test';
import assert from 'node:assert/strict';
import { diffWidgetTrees } from '../../tools/ue427/src/reading/recipes/offline/widget-tree-diff.mjs';
import { OFFLINE_TRUST_LIMITATION } from '../../tools/ue427/src/offline-trust.mjs';
import { BUILD_ID, HISTORICAL_BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

function fixture() {
  return { ...structuredClone(full), umg_applicable: true, tree_available: true, root_widget: 'Root', widgets: [
    { name: 'Root', path: '/Tree.Root', panel_parent: '', children: ['A', 'B'] },
    { name: 'A', path: '/Tree.A', panel_parent: 'Root', children: [] },
    { name: 'B', path: '/Tree.B', panel_parent: 'Root', children: [] },
  ] };
}
function diff(a, b, opts = {}) {
  return diffWidgetTrees({ project: a.project, asset: a.asset, build: a.build_id, beforeSession: a.session, afterSession: b.session, before: JSON.stringify(a), after: JSON.stringify(b), maxInputBytes: 100000, maxWidgets: 20, maxEdges: 20, maxChanges: 20, ...opts });
}
const root = result => result.changes.find(c => c.path === '/Tree.Root');

test('compares exact ordered reported child paths and labels candidate pairs', () => {
  const a = fixture(), b = fixture(); b.session = 'other-session'; b.widgets[0].children.reverse();
  let result = diff(a, b);
  assert.deepEqual(root(result), { path: '/Tree.Root', status: 'candidate_pair', comparison: 'report_sequence_different', before_children: ['/Tree.A', '/Tree.B'], after_children: ['/Tree.B', '/Tree.A'] });
  assert.equal(result.before.session, a.session); assert.equal(result.after.session, b.session);
  assert.equal(result.complete, true);
  result = diff(a, a); assert.equal(root(result).comparison, 'report_sequence_same');
  assert.ok(result.limitations.includes(OFFLINE_TRUST_LIMITATION));
  assert.match(result.limitations.join(' '), /native slot.*lifecycle.*causality.*temporal order.*runtime/);
});

test('compares resolved paths rather than raw reported child names', () => {
  const a = fixture(), b = fixture();
  b.widgets[1].path = '/Tree.Other';
  let result = diff(a, b);
  assert.equal(root(result).comparison, 'report_sequence_different');
  assert.deepEqual(root(result).before_children, ['/Tree.A', '/Tree.B']);
  assert.deepEqual(root(result).after_children, ['/Tree.Other', '/Tree.B']);
  b.widgets[1].path = '/Tree.A'; b.widgets[1].name = 'Renamed'; b.widgets[0].children[0] = 'Renamed';
  result = diff(a, b);
  assert.equal(root(result).comparison, 'report_sequence_same');
  assert.deepEqual(root(result).before_children, ['/Tree.A', '/Tree.B']);
  assert.deepEqual(root(result).after_children, ['/Tree.A', '/Tree.B']);
});

test('compares empty and nonempty reports without asserting additions', () => {
  const a = fixture(), b = fixture(); b.widgets = [b.widgets[0]]; b.widgets[0].children = [];
  const result = diff(a, b);
  assert.equal(root(result).comparison, 'report_sequence_different');
  assert.deepEqual(root(result).after_children, []);
  assert.equal(result.changes.find(c => c.path === '/Tree.A').status, 'unknown');
  assert.equal(result.complete, false);
});

test('missing children, incomplete coverage, cycles and duplicate declarations are unknown', () => {
  const variants = [
    b => { delete b.widgets[1].children; b.widgets[1].class = '/Script/UMG.TextBlock'; },
    b => { b.complete_for_scope = false; },
    b => { b.widgets[1].children = ['Root']; },
    b => { b.widgets[0].children.push('A'); },
    b => { b.widgets.push({ ...b.widgets[1] }); },
    b => { b.tree_available = false; delete b.widgets; },
  ];
  for (const mutate of variants) {
    const a = fixture(), b = fixture(); mutate(b); const result = diff(a, b);
    assert.equal(root(result).status, 'unknown'); assert.equal(result.complete, false);
    assert.ok(result.changes.every(c => c.status === 'unknown'));
  }
});

test('case aliases, non-ASCII paths and unpaired paths are unknown', () => {
  let a = fixture(), b = fixture(); b.widgets[1].path = '/tree.a';
  let result = diff(a, b); assert.equal(root(result).status, 'unknown');
  assert.equal(result.changes.find(c => c.path === '/Tree.A').status, 'unknown');
  a = fixture(); b = fixture(); a.widgets[1].path = b.widgets[1].path = '/Tree.按钮';
  result = diff(a, b); assert.equal(root(result).status, 'unknown');
  assert.equal(result.changes.find(c => c.path === '/Tree.按钮').status, 'unknown');
});

test('non-ASCII widget and child names suppress all candidate pairs even with ASCII paths', () => {
  for (const side of ['before', 'after']) {
    const a = fixture(), b = fixture(), modified = side === 'before' ? a : b;
    modified.widgets[1].name = '按钮'; modified.widgets[0].children[0] = '按钮';
    const result = diff(a, b);
    assert.equal(result.complete, false);
    assert.ok(result.changes.length > 0);
    assert.ok(result.changes.every(c => c.status === 'unknown' && c.reason === 'non_ascii_identity'));
  }
});

test('an unmatched non-ASCII reported child name is unknown even with ASCII widget names', () => {
  for (const side of ['before', 'after']) {
    const a = fixture(), b = fixture(), modified = side === 'before' ? a : b;
    modified.widgets[0].children[0] = '按钮';
    const result = diff(a, b);
    assert.equal(result.complete, false);
    assert.equal(root(result).status, 'unknown');
    assert.ok(result.changes.every(c => c.status === 'unknown'));
  }
});

test('budgets prevent false conclusions and bound output', () => {
  const a = fixture(), b = fixture(), bytes = Buffer.byteLength(JSON.stringify(a)) + Buffer.byteLength(JSON.stringify(b));
  assert.throws(() => diff(a, b, { maxInputBytes: bytes - 1 }), RangeError);
  assert.equal(diff(a, b, { maxInputBytes: bytes }).complete, true);
  for (const options of [{ maxWidgets: 1 }, { maxEdges: 0 }]) {
    const result = diff(a, b, options); assert.equal(result.truncated, true); assert.equal(root(result).status, 'unknown');
  }
  const result = diff(a, b, { maxChanges: 0 }); assert.deepEqual(result.changes, []); assert.equal(result.truncated, true); assert.equal(result.complete, false);
  const limitations = result.limitations.join(' ');
  assert.match(limitations, /maxWidgets and maxEdges are separate per-receipt output count limits/);
  assert.match(limitations, /maxChanges limits output record count, not output bytes/);
  assert.match(limitations, /already allocated input, JSON parsing, or preprocessing and comparison work/);
  const partial = diff(a, b, { maxChanges: 1 }); assert.equal(root(partial).status, 'unknown'); assert.equal(root(partial).reason, 'budget_changes');
  for (const options of [{ maxChanges: -1 }, { maxEdges: 1.5 }, { maxWidgets: NaN }]) assert.throws(() => diff(a, b, options), TypeError);
});

test('validates both receipt identities and accepts either supported build but not mixed builds', () => {
  for (const build of [BUILD_ID, HISTORICAL_BUILD_ID]) {
    const a = fixture(), b = fixture(); a.build_id = b.build_id = build;
    assert.equal(diff(a, b).complete, true);
  }
  const a = fixture(), b = fixture(); b.build_id = HISTORICAL_BUILD_ID;
  assert.throws(() => diff(a, b), TypeError);
  b.build_id = a.build_id; b.asset = '/Game/Other'; assert.throws(() => diff(a, b), TypeError);
  assert.throws(() => diff(a, a, { beforeSession: 'wrong' }), TypeError);
  assert.throws(() => diff(a, a, { project: 'wrong' }), TypeError);
  assert.throws(() => diff(a, a, { asset: '/Game/Other' }), TypeError);
  assert.throws(() => diff(a, a, { before: '{' }), SyntaxError);
});
