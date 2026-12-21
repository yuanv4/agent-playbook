import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_ID, BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY, contractFor, HISTORICAL_BUILD_ID, BLUEPRINT_WIDGET_STORED_ENABLED_CAPABILITY as ENABLED, BLUEPRINT_WIDGET_STORED_VISIBILITY_CAPABILITY as VISIBILITY, BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY as TEXT } from '../../tools/ue427/src/contract/wire.mjs';
import { makeRequest, makeReceipt, parseWith } from '../fixtures/support.mjs';
import { parseOfflineReceipt } from '../../tools/ue427/src/protocol.mjs';

// --- widget-cached-text.test.mjs ---
{
const request = makeRequest({ view: 'full', loadIfNeeded: false });
const widget = () => ({ class: '/Script/UMG.TextBlock', cached_display_text: 'Widget persistence probe', value_source: 'asset_widget_tree' });
const receipt = () => makeReceipt({ build_id: BUILD_ID, capabilities: [BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY], widgets: [widget()] });

test('cached TextBlock display capability is optional for full receipts', () => {
  assert.ok(contractFor('inspect', 'full').optionalCapabilities.includes(BLUEPRINT_WIDGET_CACHED_TEXT_CAPABILITY));
  const legacy = makeReceipt({ widgets: [{ class: '/Script/UMG.TextBlock', text_omitted: 'text_unavailable' }] });
  assert.deepEqual(parseWith(legacy, request), legacy);
});

test('public parser preserves literal, empty, Unicode and explicit string-table omission without graphs', () => {
  for (const text of ['Widget persistence probe', '', '文本 Ω', '  ']) {
    const value = receipt(); value.widgets[0].cached_display_text = text;
    assert.equal(parseWith(value, request).widgets[0].cached_display_text, text);
  }
  const omitted = receipt(); delete omitted.widgets[0].cached_display_text;
  omitted.widgets[0].cached_display_text_omitted = 'string_table_reference';
  assert.deepEqual(parseWith(omitted, request), omitted);
  const subclass = receipt(); subclass.widgets[0].class = '/Script/Example.DerivedTextBlock';
  assert.deepEqual(parseWith(subclass, request), subclass);
  const empty = receipt(); empty.widgets = [];
  assert.deepEqual(parseWith(empty, request), empty);
  const spin = receipt(); spin.widgets = [{ class: '/Script/UMG.SpinBox', stored_value: 0, value_source: 'asset_widget_tree' }];
  assert.deepEqual(parseWith(spin, request), spin);
});

test('historical offline identity cannot advertise the new capability', () => {
  const value = receipt(); value.asset = request.asset; value.build_id = 'UE427EditorBridge-0.10.0-world-lifecycle-guard-v1';
  assert.throws(() => parseOfflineReceipt(JSON.stringify(value), {
    request: { ...request, session: 's' }, requestId: 'test', build: value.build_id,
  }), /cached text receipt invalid/);
});

const invalid = [
  ['missing widgets', r => { delete r.widgets; }],
  ['wrong widgets type', r => { r.widgets = {}; }],
  ['nonobject widget', r => { r.widgets = [null]; }],
  ['wrong build', r => { r.build_id = 'old'; }],
  ['missing build', r => { delete r.build_id; }],
  ['extension without capability', r => { r.capabilities = []; }],
  ['omission without capability', r => { r.capabilities = []; delete r.widgets[0].cached_display_text; r.widgets[0].cached_display_text_omitted = 'string_table_reference'; }],
  ['wrong value type', r => { r.widgets[0].cached_display_text = 1; }],
  ['both alternatives', r => { r.widgets[0].cached_display_text_omitted = 'string_table_reference'; }],
  ['neither alternative', r => { delete r.widgets[0].cached_display_text; }],
  ['wrong omission', r => { delete r.widgets[0].cached_display_text; r.widgets[0].cached_display_text_omitted = 'text_unavailable'; }],
  ['wrong provenance', r => { r.widgets[0].value_source = 'Slate'; }],
  ['missing provenance', r => { delete r.widgets[0].value_source; }],
  ['subclass invalid extension', r => { r.widgets[0].class = '/Script/Example.DerivedTextBlock'; r.widgets[0].cached_display_text = null; }],
  ...['text', 'text_omitted', 'stored_text', 'stored_text_omitted'].map(key => [`conflicting ${key}`, r => { r.widgets[0][key] = ''; }]),
];
for (const [name, mutate] of invalid) test(`cached display rejects ${name} before graph processing`, () => {
  const value = receipt(); mutate(value);
  assert.throws(() => parseWith(value, request), Error);
});
}

// --- widget-stored-enabled.test.mjs ---
{
const request = makeRequest({ view: 'full', loadIfNeeded: false });
const widget = value => ({ stored_is_enabled: value, stored_is_enabled_source: 'asset_widget_tree' });
const receipt = () => makeReceipt({ build_id: BUILD_ID, capabilities: [ENABLED], widgets: [widget(false), widget(true)] });

test('enabled-only receipts preserve literal parent and child states and accept empty trees', () => {
  assert.ok(contractFor('inspect', 'full').optionalCapabilities.includes(ENABLED));
  const r = receipt(); assert.deepEqual(parseWith(r, request), r);
  r.widgets = []; assert.deepEqual(parseWith(r, request), r);
});
test('enabled validation combines independently with text and visibility', () => {
  const r = receipt(); r.capabilities.push(TEXT, VISIBILITY);
  r.widgets = [{ ...widget(false), class: '/Script/UMG.TextBlock', cached_display_text: 'x', value_source: 'asset_widget_tree', stored_visibility: 'hidden', stored_visibility_source: 'asset_widget_tree' }];
  assert.deepEqual(parseWith(r, request), r);
});
for (const [name, mutate] of [
  ['missing widgets', r => delete r.widgets], ...[null, {}].map(x => [`widgets ${JSON.stringify(x)}`, r => { r.widgets = x; }]),
  ...[null, [], 'x', 0, false].map(x => [`entry ${JSON.stringify(x)}`, r => { r.widgets = [x]; }]),
  ['missing value', r => delete r.widgets[0].stored_is_enabled], ['missing source', r => delete r.widgets[0].stored_is_enabled_source],
  ...[null, 'true', 1, {}, []].map(x => [`value ${JSON.stringify(x)}`, r => { r.widgets[0].stored_is_enabled = x; }]),
  ['wrong source', r => { r.widgets[0].stored_is_enabled_source = 'slate'; }], ['omission', r => { r.widgets[0].stored_is_enabled_omitted = null; }],
  ...['stored_is_enabled', 'stored_is_enabled_source', 'stored_is_enabled_omitted'].map(key => [`${key} without capability`, r => { r.capabilities = []; r.widgets = [{ [key]: null }]; }]),
  ['missing build', r => delete r.build_id], ['wrong build', r => { r.build_id = 'wrong'; }],
]) test(`enabled receipt rejects ${name}`, () => { const r = receipt(); mutate(r); assert.throws(() => parseWith(r, request)); });
test('historical identity cannot spoof enabled and former current is rejected offline', () => {
  const r = receipt(); r.asset = request.asset; r.build_id = HISTORICAL_BUILD_ID;
  assert.throws(() => parseOfflineReceipt(JSON.stringify(r), { request: { ...request, session: 's' }, requestId: 'test', build: HISTORICAL_BUILD_ID }), /stored enabled receipt invalid/);
  r.build_id = 'UE427EditorBridge-0.10.0-widget-stored-visibility-v1';
  assert.throws(() => parseOfflineReceipt(JSON.stringify(r), { request: { ...request, session: 's' }, requestId: 'test', build: r.build_id }));
  r.build_id = BUILD_ID;
  assert.throws(() => parseOfflineReceipt(JSON.stringify(r), { request: { ...request, session: 's' }, requestId: 'test', build: HISTORICAL_BUILD_ID }));
});
}

// --- widget-stored-visibility.test.mjs ---
{
const request = makeRequest({ view: 'full', loadIfNeeded: false });
const widget = (stored_visibility = 'visible') => ({ class: '/Script/UMG.CanvasPanel', stored_visibility, stored_visibility_source: 'asset_widget_tree' });
const receipt = () => makeReceipt({ build_id: BUILD_ID, capabilities: [VISIBILITY], widgets: [widget()] });

test('stored visibility accepts five values on each widget and empty trees', () => {
  assert.ok(contractFor('inspect', 'full').optionalCapabilities.includes(VISIBILITY));
  for (const value of ['visible', 'collapsed', 'hidden', 'hit_test_invisible', 'self_hit_test_invisible']) {
    const r = receipt(); r.widgets = [widget(value), { ...widget(value), class: '/Script/UMG.Button' }];
    assert.deepEqual(parseWith(r, request), r);
  }
  const r = receipt(); r.widgets = []; assert.deepEqual(parseWith(r, request), r);
});

test('cached text and visibility capabilities are independent', () => {
  const visibilityOnly = receipt(); assert.deepEqual(parseWith(visibilityOnly, request), visibilityOnly);
  const cachedOnly = receipt(); cachedOnly.capabilities = [TEXT]; cachedOnly.widgets = [{ class: '/Script/UMG.TextBlock', cached_display_text: 'x', value_source: 'asset_widget_tree' }];
  assert.deepEqual(parseWith(cachedOnly, request), cachedOnly);
  const both = receipt(); both.capabilities.push(TEXT); both.widgets.push({ ...widget('hidden'), class: '/Script/UMG.TextBlock', cached_display_text: 'x', value_source: 'asset_widget_tree' });
  assert.deepEqual(parseWith(both, request), both);
});

test('historical offline build cannot advertise stored visibility', () => {
  const r = receipt(); r.asset = request.asset; r.build_id = HISTORICAL_BUILD_ID;
  assert.throws(() => parseOfflineReceipt(JSON.stringify(r), { request: { ...request, session: 's' }, requestId: 'test', build: HISTORICAL_BUILD_ID }), /stored visibility receipt invalid/);
});

for (const [name, mutate] of [
  ['missing widgets', r => delete r.widgets], ['wrong widgets', r => r.widgets = {}], ['nonobject widget', r => r.widgets = [null]],
  ['wrong build', r => r.build_id = 'old'], ['missing build', r => delete r.build_id],
  ['missing value', r => delete r.widgets[0].stored_visibility], ['missing source', r => delete r.widgets[0].stored_visibility_source],
  ['wrong source', r => r.widgets[0].stored_visibility_source = 'slate'], ['unknown value', r => r.widgets[0].stored_visibility = 'unknown'],
  ['null value', r => r.widgets[0].stored_visibility = null], ['numeric value', r => r.widgets[0].stored_visibility = 0],
  ['omission', r => r.widgets[0].stored_visibility_omitted = 'invalid_enum'],
  ['value without capability', r => r.capabilities = []],
  ['source without capability', r => { r.capabilities = []; delete r.widgets[0].stored_visibility; }],
  ['omission without capability', r => { r.capabilities = []; r.widgets = [{ stored_visibility_omitted: 'invalid_enum' }]; }],
]) test(`stored visibility rejects ${name}`, () => { const r = receipt(); mutate(r); assert.throws(() => parseWith(r, request)); });
}
