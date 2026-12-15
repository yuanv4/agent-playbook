import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { queryWidgetReceipt, WIDGET_QUERY_LIMITS } from '../src/widget-query.mjs';
import { createUE427Service, renderToolResult, toolDefinitions } from '../adapters/dsh/core.js';
import { HISTORICAL_BUILD_ID } from '../src/contract/wire.mjs';
import { full } from './fixtures/receipts.mjs';
import { apply } from '../adapters/dsh/dsh.js';

function fixture() {
  return { ...structuredClone(full), capabilities: [...full.capabilities, 'blueprint_widget_cached_text_v1', 'blueprint_widget_stored_visibility_v1', 'blueprint_widget_stored_enabled_v1'], umg_applicable: true, tree_available: true, root_widget: 'Root', widgets: [
    { path: '/Tree.Root', name: 'Root', class: '/Script/UMG.CanvasPanel', panel_parent: '', children: ['Label'], stored_visibility: 'visible', stored_visibility_source: 'asset_widget_tree', stored_is_enabled: true, stored_is_enabled_source: 'asset_widget_tree' },
    { path: '/Tree.Label', name: 'Label', class: '/Script/UMG.TextBlock', panel_parent: 'Root', slot_present: true, slot_class: '/Script/UMG.CanvasPanelSlot', offsets: { left: 1, top: 2, right: 3, bottom: 4 }, stored_visibility: 'hidden', stored_visibility_source: 'asset_widget_tree', stored_is_enabled: false, stored_is_enabled_source: 'asset_widget_tree', cached_display_text: '', value_source: 'asset_widget_tree' },
  ] };
}
const args = { project: full.project, asset: full.asset, session: full.session, build: full.build_id, requestId: full.request_id, receiptPath: path.resolve('fixture.json'), widgetPath: '/Tree.Label' };
const readArgs = { content: 'widget.tree', selector: { widgetPath: args.widgetPath }, source: { receiptPath: args.receiptPath, project: args.project, asset: args.asset, session: args.session, build: args.build, requestId: args.requestId, operation: 'inspect', view: 'full', selection: {} } };
const query = (report = fixture(), options = {}) => queryWidgetReceipt({ ...args, ...options }, JSON.stringify(report));

test('queries exact stored configuration with provenance and conservative tree coverage', () => {
  const result = query();
  assert.equal(result.status, 'found');
  assert.deepEqual(result.selectedFacts.cached_display_text, { state: 'present', value: '' });
  assert.deepEqual(result.selectedFacts.stored_is_enabled, { state: 'present', value: false });
  assert.equal(result.selectedFacts.offsets.value.left, 1);
  assert.equal(result.selectedFacts.stored_visibility.value, 'hidden');
  assert.equal(result.selectedFacts.stored_visibility_source.value, 'asset_widget_tree');
  assert.deepEqual(result.selectedFacts.children, { state: 'missing' });
  assert.equal(result.coverage.treeComplete, false);
  assert.ok(result.coverage.reasons.includes('coverage_unknown'));
  assert.equal(result.adjacent.edges[0].status, 'unknown');
  assert.equal(result.receiptRef.requestId, full.request_id);
  assert.match(result.limitations.join(' '), /not Slate/);
});

test('distinguishes non-Widget Blueprints from an unavailable Widget tree', () => {
  for (const applicable of [false, true]) {
    const report = fixture();
    report.umg_applicable = applicable; report.tree_available = false; report.widgets = [];
    const result = query(report);
    assert.equal(result.status, 'unmatched');
    assert.equal(result.coverage.umgApplicable, applicable);
    assert.equal(result.coverage.treeAvailable, false);
    assert.equal(result.coverage.reasons.includes('not_widget_blueprint'), !applicable);
    assert.equal(result.coverage.complete, false);
  }
});

test('separates null, missing, omitted and empty values', () => {
  const report = fixture(); report.widgets[1].offsets = null;
  delete report.widgets[1].cached_display_text;
  report.widgets[1].cached_display_text_omitted = 'string_table_reference';
  let result = query(report);
  assert.deepEqual(result.selectedFacts.offsets, { state: 'present', value: null });
  assert.deepEqual(result.selectedFacts.cached_display_text, { state: 'omitted', reason: 'string_table_reference' });
  delete report.widgets[1].cached_display_text_omitted;
  report.capabilities = report.capabilities.filter(cap => cap !== 'blueprint_widget_cached_text_v1');
  report.widgets[1].text_omitted = 'text_unavailable';
  result = query(report);
  assert.equal(result.selectedFacts.cached_display_text.reason, 'text_unavailable');
});

test('uses paths even with duplicate names and refuses duplicate paths', () => {
  const report = fixture(); report.widgets.push({ ...report.widgets[1], path: '/Tree.Other', cached_display_text: 'other' });
  let result = query(report);
  assert.equal(result.status, 'found');
  assert.equal(result.selectedFacts.cached_display_text.value, '');
  assert.ok(result.coverage.reasons.includes('duplicate'));
  report.widgets[2].path = '/Tree.Label';
  result = query(report);
  assert.equal(result.status, 'ambiguous');
  assert.deepEqual(result.selectedFacts, {});
  assert.equal(query(report, { widgetPath: 'Label' }).status, 'unmatched');
  assert.equal(query(report, { widgetPath: '/tree.label' }).status, 'unmatched');
});

test('rejects identity mismatches and keeps the parser historical allowlist', () => {
  for (const key of ['project', 'asset', 'session', 'build', 'requestId']) assert.throws(() => query(fixture(), { [key]: 'wrong' }), TypeError);
  const report = { ...structuredClone(full), build_id: HISTORICAL_BUILD_ID, umg_applicable: true, tree_available: true, root_widget: 'Legacy', widgets: [{ name: 'Legacy', path: '/Tree.Legacy', panel_parent: '' }] };
  assert.equal(query(report, { build: HISTORICAL_BUILD_ID, widgetPath: '/Tree.Legacy' }).status, 'found');
  report.build_id = 'arbitrary-historical-build';
  assert.throws(() => query(report, { build: report.build_id }), TypeError);
});

test('bounds UTF-8 output and marks omitted values without changing original evidence', () => {
  const report = fixture(); report.widgets[1].cached_display_text = '文字'.repeat(10000);
  const result = query(report, { maxOutputBytes: 4096 });
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 4096);
  assert.deepEqual(result.selectedFacts.cached_display_text, { state: 'omitted', reason: 'output_budget' });
  assert.ok(result.coverage.reasons.includes('output_budget'));
  assert.equal(report.widgets[1].cached_display_text.length, 20000);
  assert.throws(() => query(report, { maxOutputBytes: 4095 }), RangeError);
  assert.throws(() => queryWidgetReceipt(args, ' '.repeat(WIDGET_QUERY_LIMITS.maxInputBytes + 1)), RangeError);
});

test('core exposes the offline query and model rendering without Editor or maintenance access', async () => {
  const forbidden = () => { throw new Error('unexpected live access'); };
  let read;
  const service = createUE427Service({ policy: { authorize: forbidden, assertWritable: forbidden }, editorRequest: forbidden, manageBridge: forbidden, readReceipt(file, options) { read = { file, options }; return JSON.stringify({ ...fixture(), load_if_needed: false }); } });
  const result = await service.execute('ue427_read', readArgs);
  assert.equal(read.file, args.receiptPath);
  assert.equal(read.options.maxInputBytes, WIDGET_QUERY_LIMITS.maxInputBytes);
  assert.equal(JSON.parse(renderToolResult('ue427_read', readArgs, result)[0].text).facts['widget.tree'].selection.selectedFacts.stored_is_enabled.value, false);
  assert.equal(toolDefinitions.find(definition => definition.name === 'ue427_read').effect, 'read');
});

test('registered host tool reads through its filesystem and does not publish requests', async () => {
  const definitions = [];
  const forbidden = () => { throw new Error('unexpected live access'); };
  const ctx = { effect: fn => fn(), tools: { register: definition => definitions.push(definition) }, approval: { request: forbidden }, fs: { resolve: async value => ({ path: value }), streamText: async function* () { yield JSON.stringify({ ...fixture(), load_if_needed: false }); } } };
  apply(ctx, undefined, { editorRequest: forbidden, manageBridge: forbidden });
  const result = await definitions.find(definition => definition.name === 'ue427_read').execute(readArgs, {});
  assert.equal(result.facts['widget.tree'].selection.status, 'found');
});
