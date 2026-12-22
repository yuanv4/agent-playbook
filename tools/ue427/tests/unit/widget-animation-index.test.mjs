import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { runNode } from '../fixtures/subprocess.mjs';
import { indexWidgetAnimation } from '../../src/reading/recipes/offline/widget-animation-index.mjs';
import { summarize } from '../../src/presentation.mjs';
import { BUILD_ID, BLUEPRINT_WIDGET_ANIMATION_STRUCTURE_CAPABILITY as CAP, contractFor } from '../../src/contract/wire.mjs';
import { full } from '../fixtures/receipts.mjs';

function fixture() {
  const animation = (source, owner, path) => ({ source, owner, path, name: 'Fade', widget_tree_path: `${owner}.Tree`, movie_scene_path: `${path}.Scene`, movie_scene_available: true, tick_resolution: { numerator: 30000, denominator: 1001 }, display_rate: { numerator: 30, denominator: 1 }, playback_range: { lower: { type: 'inclusive', frame: -30, seconds: -1.001 }, upper: { type: 'open' } }, animation_bindings: [{ guid: 'guid', widget_name: 'Child', status: 'resolved_widget' }], movie_scene_bindings: [{ guid: 'guid', name: 'Child', animation_binding_status: 'matched', animation_binding_count: 1, tracks: [{ path: '/track', class: '/float', property_name: 'RenderOpacity', sections: [{ path: '/section', class: '/unknown', support: 'unsupported', channels: [] }] }] }], master_tracks: [] });
  return { ...structuredClone(full), umg_applicable: true, capabilities: [...full.capabilities, CAP], widget_animation_structure: { version: 1, source: 'resident_editor_objects', supported_scope: ['float_sections'], limitations: [], authored: [animation('authored', '/bp', '/authored')], generated: [animation('generated', '/class', '/generated')] } };
}
const input = (r, selectors = {}) => ({ project: r.project, session: r.session, build: BUILD_ID, receipt: JSON.stringify(r), source: 'authored', maxInputBytes: 100000, maxOutputBytes: 100000, maxRecords: 20, ...selectors });

test('optional capability leaves old receipts available without pretending structure is empty', () => {
  assert.ok(contractFor('inspect', 'full').optionalCapabilities.includes(CAP));
  const old = structuredClone(full);
  assert.equal(indexWidgetAnimation(input(old)).status, 'unavailable');
  const r = fixture(); delete r.widget_animation_structure;
  assert.equal(indexWidgetAnimation(input(r)).status, 'invalid_structure');
  r.umg_applicable = false;
  assert.equal(indexWidgetAnimation(input(r)).status, 'not_applicable');
  const future = fixture(); future.widget_animation_structure.version = 2;
  assert.equal(indexWidgetAnimation(input(future)).status, 'unsupported_version');
});

test('selects source, animation, binding and track without copying unrelated payload', () => {
  const r = fixture();
  r.widget_animation_structure.authored[0].movie_scene_bindings[0].name = 'Different display name';
  let result = indexWidgetAnimation(input(r, { source: 'generated' }));
  assert.equal(result.records[0].owner, '/class');
  assert.equal(result.records[0].animation_path, '/generated');
  assert.deepEqual(result.records[0].tick_resolution, { numerator: 30000, denominator: 1001 });
  assert.equal(result.records[0].playback_range.lower.seconds, -1.001);
  assert.ok(!JSON.stringify(result).includes('/authored'));
  result = indexWidgetAnimation(input(r, { animationPath: '/authored', binding: 'Child', trackPath: '/track' }));
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].support, 'contains_unsupported_sections');
  assert.equal(result.records[0].display_rate.numerator, 30);
  assert.equal(result.records[0].playback_range.lower.frame, -30);
  assert.equal(result.records[0].binding.animation_binding_status, 'matched');
  assert.ok(!JSON.stringify(result.records).includes('/generated'));
  assert.equal(indexWidgetAnimation(input(r, { binding: 'absent' })).status, 'not_found');
  assert.equal(indexWidgetAnimation(input(r, { maxRecords: 0 })).status, 'truncated');
  assert.throws(() => indexWidgetAnimation(input(r, { maxInputBytes: 1 })), RangeError);
  const listed = indexWidgetAnimation(input(r, { binding: 'Child' }));
  assert.equal(listed.records.find(item => item.kind === 'track').track.path, '/track');
  assert.equal(listed.records.find(item => item.kind === 'track').track.sections[0].channels.length, 0);
  const track = r.widget_animation_structure.authored[0].movie_scene_bindings[0].tracks[0];
  track.sections[0].channels = [{ name: 'value', enabled: true, keys: Array(5000).fill({ frame: 1, value: 2 }) }];
  const bounded = indexWidgetAnimation(input(r, { trackPath: '/track', maxOutputBytes: 2500, maxInputBytes: 500000 }));
  assert.equal(bounded.status, 'truncated');
  assert.equal(bounded.records[0].omitted, 'output_byte_budget');
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 2500);
  track.sections[0].channels.push(null);
  assert.equal(indexWidgetAnimation(input(r, { maxInputBytes: 500000, maxRecords: 0 })).status, 'invalid_structure');
  track.sections[0].channels.pop();
  track.sections[0].support = 'future_section';
  assert.equal(indexWidgetAnimation(input(r, { trackPath: '/track', maxInputBytes: 500000 })).records[0].support, 'contains_unsupported_sections');
  track.sections[0].channels[0].keys = null;
  assert.equal(indexWidgetAnimation(input(r, { maxInputBytes: 500000 })).status, 'invalid_structure');
});

test('CLI runs same projection and summary keeps payload at receiptPath', () => {
  const r = fixture();
  const config = input(r, { trackPath: '/track' });
  const child = runNode([fileURLToPath(new URL('../../src/reading/recipes/offline/widget-animation-index.mjs', import.meta.url))], { input: JSON.stringify(config) });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), indexWidgetAnimation(config));
  const summary = JSON.parse(summarize({ report: r, receiptPath: '/tmp/receipt.json', elapsedMs: 1 }, { operation: 'inspect', view: 'full' }));
  assert.equal(summary.receiptPath, '/tmp/receipt.json');
  assert.equal(summary.widget_animation_structure, undefined);
  assert.ok(!JSON.stringify(summary).includes('/section'));
});
