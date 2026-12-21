import test from 'node:test';
import assert from 'node:assert/strict';
import { indexNiagaraStructure } from '../../tools/ue427/src/reading/recipes/offline/niagara-structure-index.mjs';
import { BUILD_ID, project } from '../fixtures/support.mjs';

const sections = ['system', 'emitters', 'renderers', 'scripts', 'graphs'];
const asset = '/Game/FX/NS_Test';
const objectPath = `${asset}.NS_Test`;
const identity = path => ({ path, class: '/Script/Niagara.X', unavailable_fields: [] });
const fields = names => Object.fromEntries(names.split(' ').map(name => [name, false]));
const fixture = () => ({
  schema: 'ue427-editor-receipt-v1', request_id: 'r1', project, session: 's', status: 'ok',
  asset: objectPath, asset_kind: 'niagara_system', build_id: BUILD_ID, report_version: 'ue427-niagara-report-v2',
  capabilities: ['niagara_inspect_v1', 'niagara_selective_v1', 'load_if_needed_v1'], view: 'full',
  scope: 'selected-authored-niagara-reflection-sections-and-reachable-objects', limitations: ['No simulation'], complete_for_scope: true,
  load_if_needed: true, was_loaded: true, loaded_by_request: false,
  requested_sections: sections, requested_object_paths: [], unmatched_object_paths: [],
  niagara: { ...identity(objectPath), ...fields('ExposedParameters SystemSpawnScript SystemUpdateScript bFixedBounds FixedBounds'), partial: false, emitter_handles_available: true, emitter_handles: [],
    emitters: [{ ...identity(`${objectPath}:E`), ...fields('bLocalSpace bDeterminism RandomSeed SimTarget FixedBounds SpawnScriptProps UpdateScriptProps EmitterSpawnScriptProps EmitterUpdateScriptProps EventHandlerScriptProps SimulationStages RendererProperties GraphSource') }], renderers: [{ ...identity(`${objectPath}:R`), ...fields('bIsEnabled Material Meshes OverrideMaterials FacingMode Alignment SortMode SubImageSize PositionBinding ColorBinding VelocityBinding RendererVisibilityTag') }],
    scripts: [{ ...identity(`${objectPath}:S`), ...fields('Usage UsageId ExposedVersion bVersioningEnabled RapidIterationParameters'), legacy_source: `${objectPath}:Source`, versions: [] }],
    graphs: [{ ...identity(`${objectPath}:G`), nodes: [{ ...identity(`${objectPath}:N`), ...fields('FunctionScript SelectedScriptVersion FunctionDisplayName Signature ScriptType ScriptTypeId'), guid: 'abc', pins: [
      { id: 'id', name: '输入', direction: 'input', links: [`${objectPath}:Other:pin`] },
    ] }] }],
  },
});
const run = (r, options = {}) => indexNiagaraStructure({ project, session: 's', build: BUILD_ID, asset, requestId: 'r1', sections, receipt: JSON.stringify(r), maxInputBytes: 100000, maxRecords: 100, maxOutputBytes: 100000, ...options });

test('indexes reported structures and exact JSON pointer provenance without inferred relationships', () => {
  const out = run(fixture());
  assert.deepEqual(out.records.map(x => x.kind), ['system', 'emitter', 'script', 'renderer', 'graph', 'node', 'pin', 'link']);
  assert.equal(out.records.at(-1).source, '/niagara/graphs/0/nodes/0/pins/0/links/0');
  assert.equal(out.records.at(-1).raw, `${objectPath}:Other:pin`);
  assert.equal(out.sections.graphs.status, 'unknown');
  assert.ok(out.sections.graphs.reasons.includes('native_graph_coverage_unavailable'));
  assert.ok(!('execution_order' in out));
  assert.ok(!('reference_count' in out.records.find(x => x.kind === 'graph')));
});

test('unrequested, unmatched, partial, missing and omitted evidence is unknown', () => {
  const r = fixture();
  r.requested_sections = ['graphs', 'scripts'];
  r.requested_object_paths = [`${objectPath}:Missing`]; r.unmatched_object_paths = [...r.requested_object_paths];
  r.complete_for_scope = false; r.niagara.partial = true;
  delete r.niagara.scripts;
  r.niagara.graphs[0].nodes[0].pins[0].links = [{ omitted: 'null_link' }];
  const out = run(r, { sections: r.requested_sections, objectPaths: r.requested_object_paths });
  assert.deepEqual(out.sections.emitters, { status: 'unknown', reasons: ['not_requested'] });
  assert.ok(out.sections.scripts.reasons.includes('missing_section'));
  for (const reason of ['unmatched_object_paths', 'partial', 'incomplete_receipt', 'omitted']) assert.ok(out.sections.graphs.reasons.includes(reason));
  assert.equal(out.sections.graphs.status, 'unknown');
});

test('enforces identity, validator capability and independent selector echoes', () => {
  for (const patch of [{ request_id: 'other' }, { project: 'other' }, { session: 'other' }, { asset: '/Game/Other.Other' }, { status: 'error' }, { build_id: 'old' }, { report_version: 'old' }, { capabilities: [] }, { requested_sections: [...sections].reverse() }, { requested_object_paths: [`${objectPath}:E`] }, { unmatched_object_paths: [`${objectPath}:E`] }]) {
    assert.throws(() => run({ ...fixture(), ...patch }));
  }
  assert.throws(() => run(fixture(), { sections: ['graphs', 'graphs'] }), TypeError);
  assert.throws(() => run(fixture(), { objectPaths: ['/Game/X.X', '/game/x.x'] }), TypeError);
  assert.throws(() => run(fixture(), { receipt: '{' }), SyntaxError);
});

test('UTF-8 input and serialized output budgets are enforced without false completeness', () => {
  const r = fixture(); const encoded = JSON.stringify(r); const size = Buffer.byteLength(encoded);
  assert.throws(() => run(r, { maxInputBytes: size - 1 }), RangeError);
  assert.equal(run(r, { maxInputBytes: size }).input_bytes, size);
  const limited = run(r, { maxRecords: 2 });
  assert.equal(limited.records.length, 2);
  assert.equal(limited.sections.graphs.status, 'unknown');
  const full = run(r); const budget = Buffer.byteLength(JSON.stringify(full)) - 50;
  const clipped = run(r, { maxOutputBytes: budget });
  assert.ok(Buffer.byteLength(JSON.stringify(clipped)) <= budget);
  assert.ok(Object.values(clipped.sections).some(s => s.reasons.includes('output_bytes_budget')));
  assert.throws(() => run(r, { maxOutputBytes: 0 }), RangeError);
});

test('empty arrays cannot prove coverage with unavailable native discovery', () => {
  const r = fixture();
  r.requested_sections = ['emitters', 'renderers', 'scripts', 'graphs'];
  for (const section of r.requested_sections) r.niagara[section] = [];
  delete r.niagara.emitter_handles_available;
  const out = run(r, { sections: r.requested_sections });
  for (const section of r.requested_sections) {
    assert.equal(out.sections[section].status, 'unknown');
    assert.ok(out.sections[section].reasons.includes('emitter_handle_coverage_unknown'));
  }
  assert.ok(out.sections.graphs.reasons.includes('native_graph_coverage_unavailable'));
});

test('unavailable script sources do not establish graph coverage or relationships', () => {
  const r = fixture();
  r.niagara.scripts[0].version_data_available = false;
  r.niagara.scripts[0].legacy_graph_available = false;
  r.niagara.graphs = [];
  const out = run(r);
  assert.ok(out.sections.graphs.reasons.includes('script_version_data_coverage_unknown'));
  assert.ok(out.sections.graphs.reasons.includes('script_legacy_graph_coverage_unknown'));
  assert.equal(out.sections.graphs.status, 'unknown');
  assert.equal(out.records.some(record => record.kind === 'graph'), false);
});

test('invalid system emitter handles cannot imply observed coverage', () => {
  for (const handle of [null, {}, { Id: 'id', Name: 'E', bIsEnabled: true, unavailable_fields: [] }, { Id: 'id', Name: 'E', bIsEnabled: true, unavailable_fields: 'Instance' }]) {
    const r = fixture(); r.niagara.emitter_handles = [handle];
    const out = run(r);
    assert.equal(out.sections.system.status, 'unknown');
    assert.ok(out.sections.system.reasons.includes('invalid_emitter_handle'));
  }
  const r = fixture();
  r.niagara.emitter_handles = [{ Id: 'id', Name: 'E', bIsEnabled: true, Instance: '/Game/A.A:E', unavailable_fields: [] }];
  assert.equal(run(r).sections.system.status, 'observed');
  r.niagara.emitter_handles[0] = { Id: 'id', Name: 'E', bIsEnabled: true, unavailable_fields: ['Instance'] };
  assert.ok(run(r).sections.system.reasons.includes('unavailable_fields'));
});

test('missing identities, arrays and unavailable fields prevent absence conclusions', () => {
  const r = fixture(); delete r.niagara.graphs[0].nodes[0].pins;
  r.niagara.emitters[0].unavailable_fields = ['RendererProperties'];
  delete r.niagara.renderers[0].path;
  const out = run(r);
  assert.ok(out.sections.graphs.reasons.includes('missing_pins'));
  assert.ok(out.sections.emitters.reasons.includes('unavailable_fields'));
  assert.ok(out.sections.renderers.reasons.includes('missing_identity'));
});
