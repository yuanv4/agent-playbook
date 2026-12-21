import test from 'node:test';
import assert from 'node:assert/strict';
import { indexWidgetTree } from '../../tools/ue427/src/reading/recipes/offline/widget-tree-index.mjs';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';
const project = full.project, session = full.session;
function fixture() { return { ...structuredClone(full), umg_applicable: true, tree_available: true, root_widget: 'Root', widgets: [
  { name: 'Root', path: '/Tree.Root', class: '/Script/UMG.CanvasPanel', children: ['Child'], panel_parent: '', is_variable: false },
  { name: 'Child', path: '/Tree.Child', class: '/Script/UMG.Button', children: [], panel_parent: 'Root', slot_class: '/Script/UMG.CanvasPanelSlot', offsets: { left: 1, top: 2, right: 3, bottom: 4 }, is_variable: true },
] }; }
function index(r, options = {}) { return indexWidgetTree({ project, session, build: BUILD_ID, receipt: JSON.stringify(r), maxInputBytes: 100000, maxWidgets: 20, maxEdges: 20, ...options }); }
test('preserves ordered widget facts and reports matching fields', () => {
  const result = index(fixture()); assert.equal(result.complete, true);
  assert.deepEqual(result.widgets.map(w => w.name), ['Root', 'Child']);
  assert.deepEqual(result.widgets[0].children, ['Child']);
  assert.equal(result.widgets[0].edges[0].status, 'report_fields_consistent');
  assert.equal(result.widgets[1].edges[0].status, 'report_fields_consistent');
  assert.equal(result.widgets[1].path, '/Tree.Child'); assert.equal(result.widgets[1].class, '/Script/UMG.Button');
  assert.equal(result.widgets[1].slot_class, '/Script/UMG.CanvasPanelSlot');
  assert.deepEqual(result.widgets[1].offsets, { left: 1, top: 2, right: 3, bottom: 4 }); assert.equal(result.widgets[1].is_variable, true);
  assert.match(result.limitations.join(' '), /not an independent GetParent/);
});
test('separates unknown references, duplicates, and incomplete data', () => {
  let r = fixture(); r.widgets[1].panel_parent = ''; assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
  r = fixture(); r.widgets[0].children = []; assert.equal(index(r).widgets[1].edges[0].status, 'unknown');
  r = fixture(); r.widgets[0].children = ['External']; assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
  r = fixture(); delete r.widgets[1].panel_parent; assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
  r = fixture(); r.widgets.push({ ...r.widgets[1], name: 'child', path: '/Tree.Other' }); assert.equal(index(r).widgets[0].edges[0].status, 'duplicate');
  r = fixture(); r.widgets[1].path = '/tree.root'; assert.equal(index(r).widgets[0].edges[0].status, 'duplicate');
  r = fixture(); r.widgets[0].children.push('Child'); assert.equal(index(r).widgets[0].edges[0].status, 'duplicate');
  r = fixture(); r.complete_for_scope = false; assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
});
test('treats competing paths and cycles as ambiguous, never contradictory', () => {
  let r = fixture(); r.widgets[0].children.push('Other'); r.widgets.push({ name: 'Other', path: '/Tree.Other', children: ['Child'], panel_parent: 'Root' });
  let result = index(r); assert.ok(result.reasons.includes('coverage_unknown'));
  assert.equal(result.widgets[0].edges[0].status, 'duplicate');
  assert.equal(result.widgets[1].edges[0].status, 'duplicate');
  assert.equal(result.widgets[2].edges[0].status, 'duplicate');
  r = fixture(); r.widgets[1].children = ['Root']; result = index(r);
  assert.ok(result.reasons.includes('coverage_unknown'));
  assert.ok(result.widgets.flatMap(w => w.edges).every(e => e.status === 'unknown'));
});
test('validates reported root and reachability without claiming absence', () => {
  let r = fixture(); delete r.widgets[1].children; assert.equal(index(r).complete, false); assert.ok(index(r).reasons.includes('coverage_unknown')); assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
  r = fixture(); delete r.widgets[0].children; assert.ok(index(r).reasons.includes('coverage_unknown')); assert.equal(index(r).widgets[1].edges[0].status, 'unknown');
  r = fixture(); r.widgets[1].class = '/Script/UMG.TextBlock'; delete r.widgets[1].children; assert.ok(index(r).reasons.includes('coverage_unknown'));
  r = fixture(); r.widgets[1].class = '/Game/Unknown.Custom'; delete r.widgets[1].children; assert.ok(index(r).reasons.includes('coverage_unknown'));
  r = fixture(); delete r.root_widget; assert.ok(index(r).reasons.includes('coverage_unknown'));
  r = fixture(); r.root_widget = 'Child'; assert.ok(index(r).reasons.includes('coverage_unknown'));
  r = fixture(); r.widgets.push({ name: 'Orphan', path: '/Tree.Orphan', panel_parent: 'Root' });
  assert.ok(index(r).reasons.includes('coverage_unknown')); assert.equal(index(r).widgets[0].edges[0].status, 'unknown');
  r = fixture(); r.widgets = []; r.root_widget = ''; assert.deepEqual(index(r).widgets, []); assert.equal(index(r).complete, true);
  r = fixture(); r.tree_available = false; delete r.widgets; assert.ok(index(r).reasons.includes('tree_unavailable'));
  r = fixture(); delete r.tree_available; assert.ok(index(r).reasons.includes('unknown'));
  assert.match(index(r).limitations.join(' '), /does not prove absence/);
});
test('bounds UTF-8 bytes and ordered output', () => {
  const r = fixture(); r.widgets[1].name = '按钮'; r.widgets[0].children = ['按钮']; const bytes = Buffer.byteLength(JSON.stringify(r));
  assert.throws(() => index(r, { maxInputBytes: bytes - 1 }), RangeError);
  assert.equal(index(r, { maxInputBytes: bytes }).widgets[0].edges[0].status, 'report_fields_consistent');
  let result = index(r, { maxWidgets: 1 }); assert.ok(result.reasons.includes('budget_widgets')); assert.equal(result.widgets[0].edges[0].status, 'unknown');
  result = index(r, { maxEdges: 1 }); assert.ok(result.reasons.includes('budget_edges')); assert.equal(result.emitted_edges, 1);
  result = index(r, { maxEdges: 0 }); assert.deepEqual(result.widgets[0].children, []); assert.equal(result.widgets[0].children_truncated, true);
  assert.match(result.limitations.join(' '), /not UE collection or JSON parsing memory/);
});
test('indexes a large synthetic star and retains duplicate handling', () => {
  const r = fixture(), count = 10000;
  r.widgets = [{ name: 'Root', path: '/Tree.Root', panel_parent: '', children: [] }];
  for (let i = 0; i < count; i++) {
    const child = `Child${i}`; r.widgets[0].children.push(child);
    r.widgets.push({ name: child, path: `/Tree.${child}`, panel_parent: 'Root', children: [] });
  }
  const options = { maxInputBytes: 5000000, maxWidgets: count + 1, maxEdges: count * 2 };
  let result = index(r, options);
  assert.equal(result.complete, true); assert.equal(result.emitted_edges, count * 2);
  assert.equal(result.widgets[0].edges[count - 1].status, 'report_fields_consistent');
  assert.equal(result.widgets[count].edges[0].status, 'report_fields_consistent');
  r.widgets[0].children.push('Child0'); result = index(r, { ...options, maxEdges: count * 2 + 1 });
  assert.equal(result.widgets[0].edges[0].status, 'duplicate');
});
test('checks caller identity, receipt protocol, and budgets', () => {
  const r = fixture(); for (const opts of [{ project: 'other' }, { session: 'other' }, { build: 'old' }, { maxWidgets: -1 }, { maxEdges: 1.1 }, { receipt: {} }]) assert.throws(() => index(r, opts));
  assert.throws(() => index(r, { receipt: '{' }), SyntaxError);
  for (const patch of [{ schema: 'bad' }, { build_id: 'old' }, { view: 'defaults' }, { scope: 'other' }, { status: 'error' }]) assert.throws(() => index({ ...r, ...patch }));
});
